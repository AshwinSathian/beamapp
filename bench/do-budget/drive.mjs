#!/usr/bin/env node
// SPIKE-DO throwaway driver. Node 24 built-ins only. Usage: see README.md.
// Secret: env SPIKE_SECRET (never printed). Base URL: --base or env SPIKE_BASE.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Free-plan daily limits, verified against Cloudflare docs 2026-11-22
// (durable-objects/platform/pricing, workers/platform/limits). Reset 00:00 UTC.
const LIMITS = { doRequests: 100_000, workerRequests: 100_000, gbs: 13_000 };
const CAP = 0.25; // conservative share of any daily limit, this run plus earlier runs today
const MAX_SECONDS = 3900; // hard ceiling on any run, no override
const GB = 0.125; // 128 MB
const WAKE_WINDOW_S = 10; // pessimistic: pricing Example 3 bills until hibernation
const EVICT_TAIL_S = 140; // pinned object evicted at 70-140 s

const argv = process.argv.slice(2);
const mode = argv[0];
const flags = Object.fromEntries(
  argv.slice(1).flatMap((a, i, all) => (a.startsWith("--") ? [[a.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? true : all[i + 1]]] : [])),
);
const num = (k, d) => (flags[k] === undefined ? d : Number(flags[k]));
const secret = process.env.SPIKE_SECRET ?? "";
const base = String(flags.base ?? process.env.SPIKE_BASE ?? "").replace(/\/$/, "");
const runId = randomBytes(3).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (d = new Date()) => d.toISOString();
const die = (m) => (console.error("refused: " + m), process.exit(2));

// ---------- counters: exact numbers sent, printed at the end ----------
const sent = { upgrades: 0, ping: 0, join: 0, leave: 0, tick: 0, closesByClient: 0 };
const got = { pong: 0, roster: 0, ack: 0, serverCloses: {}, errors: 0 };

// ---------- quota projection and cap ----------
function project({ rooms, seconds, upgrades, pings, realMsgs }) {
  const doReq = upgrades + pings + realMsgs + upgrades; // 1:1 reading (pessimistic), closes included
  const workerReq = upgrades + 2; // upgrades + /check + /ip or similar
  const eventsPerRoom = realMsgs / rooms;
  const billedS = Math.min(seconds + EVICT_TAIL_S, eventsPerRoom * WAKE_WINDOW_S + 20);
  return { doReq, workerReq, gbs: rooms * billedS * GB };
}
const ledgerFile = join(tmpdir(), "beam-do-budget-ledger.json");
function ledger() {
  try {
    const l = JSON.parse(readFileSync(ledgerFile, "utf8"));
    if (l.date === iso().slice(0, 10)) return l;
  } catch {}
  return { date: iso().slice(0, 10), doReq: 0, workerReq: 0, gbs: 0 };
}
function gate(p, seconds) {
  if (seconds > MAX_SECONDS) die(`duration ${seconds}s exceeds hard limit ${MAX_SECONDS}s`);
  const l = ledger();
  const rows = [
    ["DO requests", p.doReq, l.doReq, LIMITS.doRequests],
    ["Worker requests", p.workerReq, l.workerReq, LIMITS.workerRequests],
    ["GB-s (pessimistic)", p.gbs, l.gbs, LIMITS.gbs],
  ];
  console.log(`projection for this run (pessimistic: 1 DO request per message, keepalives included; ${WAKE_WINDOW_S}s billed per wake):`);
  let over = false;
  for (const [n, run, prior, lim] of rows) {
    const pct = ((run + prior) / lim) * 100;
    console.log(`  ${n.padEnd(20)} run ${run.toFixed(0).padStart(7)}  earlier today ${prior.toFixed(0).padStart(7)}  free limit ${lim}  = ${pct.toFixed(1)}% (cap ${CAP * 100}%)`);
    if (run + prior > lim * CAP) over = true;
  }
  console.log("  note: other Workers on this account share these daily quotas; this ledger only knows about this driver.");
  if (flags["dry-run"]) process.exit(0); // projection only, no ledger write, no network
  if (over && !flags["allow-over-cap"]) die("projected use is past the cap; pass --allow-over-cap to override");
  if (over) console.log("  --allow-over-cap given: proceeding past the cap");
  writeFileSync(ledgerFile, JSON.stringify({ date: l.date, doReq: l.doReq + p.doReq, workerReq: l.workerReq + p.workerReq, gbs: l.gbs + p.gbs }));
}

// ---------- plumbing ----------
function need() {
  if (!secret) die("SPIKE_SECRET is not set in the environment");
  if (!/^https?:\/\//.test(base)) die("--base (or SPIKE_BASE) must be http(s)://host");
}
const u = (path, q = {}, k = secret) => `${base}${path}?${new URLSearchParams({ ...q, k })}`;
async function preflight() {
  // The Worker compares the secret in constant time and refuses before addressing any Durable Object.
  const r = await fetch(u("/check"));
  if (r.status !== 200) die(`/check returned ${r.status}; secret missing or wrong on the Worker`);
}
function openTab(room) {
  sent.upgrades++;
  const ws = new WebSocket(u("/ws", { room }).replace(/^http/, "ws"));
  const t = { ws, openedAt: 0, closed: null, roster: null };
  ws.addEventListener("message", (e) => {
    if (e.data === "pong") return void got.pong++;
    try {
      const m = JSON.parse(e.data);
      if (m.t === "roster") (got.roster++, (t.roster = m.members));
      else if (m.t === "ack") got.ack++;
    } catch {}
  });
  ws.addEventListener("error", () => got.errors++);
  ws.addEventListener("close", (e) => {
    t.closed = { atS: (Date.now() - t.openedAt) / 1000, code: e.code, reason: e.reason };
    got.serverCloses[e.code] = (got.serverCloses[e.code] ?? 0) + 1;
  });
  t.ready = new Promise((res, rej) => {
    ws.addEventListener("open", () => ((t.openedAt = Date.now()), res(t)), { once: true });
    ws.addEventListener("close", () => rej(new Error("closed before open")), { once: true });
  });
  return t;
}
const tx = (t, kind, payload) => (t.ws.send(payload), sent[kind]++);
const ping = (t) => t.ws.readyState === 1 && tx(t, "ping", "ping");
const msg = (t, kind, o) => t.ws.readyState === 1 && tx(t, kind, JSON.stringify({ t: kind, ...o }));
function finish(extra) {
  const out = { mode, runId, ...extra, sent, got, endedAt: iso() };
  console.log("---- RUN SUMMARY (paste into docs/m0-v2-results.md) ----");
  console.log(JSON.stringify(out, null, 2));
  const totalIncoming = sent.ping + sent.join + sent.leave + sent.tick;
  console.log(`incoming WebSocket messages sent (keepalive + join + leave + tick): ${totalIncoming}; upgrades: ${sent.upgrades}`);
}
async function hold(seconds, tabs) {
  const hard = setTimeout(() => (console.error("HARD TIME LIMIT hit, exiting"), process.exit(3)), (seconds + 120) * 1000);
  hard.unref?.();
  return () => {
    for (const t of tabs) (t.ws.readyState <= 1 && (t.ws.close(1000), sent.closesByClient++));
    clearTimeout(hard);
  };
}

// ---------- modes ----------
async function runWakes() {
  // Plan steps 1+2: N tabs hold hibernating sockets with keepalives; each room gets one isolated join/leave
  // burst every --wake-every seconds (>> 140 s eviction so bursts never merge). GB-s / bursts = per-wake cost.
  const tabsN = num("tabs", 20), rooms = num("rooms", 4), seconds = num("seconds", 3600);
  const ka = num("keepalive", 45), every = num("wake-every", 150);
  const bursts = rooms * Math.floor(seconds / every);
  const p = project({ rooms, seconds, upgrades: tabsN, pings: Math.floor((tabsN * seconds) / ka), realMsgs: tabsN + 2 * bursts });
  gate(p, seconds);
  need(); await preflight();
  const startedAt = iso();
  const tabs = []; let burstsDone = 0;
  for (let i = 0; i < tabsN; i++) { tabs.push(openTab(`wakes-${runId}-${i % rooms}`)); await sleep(100); }
  await Promise.all(tabs.map((t) => t.ready));
  tabs.forEach((t, i) => msg(t, "join", { name: "tab" + i }));
  const stop = await hold(seconds, tabs);
  const timers = tabs.map((t) => setInterval(() => ping(t), ka * 1000));
  const byRoom = Array.from({ length: rooms }, (_, r) => tabs.filter((_, i) => i % rooms === r));
  let n = 0;
  const burstTimer = setInterval(() => {
    for (const group of byRoom) { const t = group[n % group.length]; msg(t, "leave"); msg(t, "join", { name: "again" }); burstsDone++; }
    n++;
  }, every * 1000);
  console.log(`running ${seconds}s: ${tabsN} tabs, ${rooms} rooms, keepalive ${ka}s, burst every ${every}s ... (Ctrl-C to abort early)`);
  await sleep(seconds * 1000);
  clearInterval(burstTimer); timers.forEach(clearInterval); stop();
  await sleep(2000);
  finish({ params: { tabsN, rooms, seconds, keepaliveS: ka, wakeEveryS: every }, startedAt, queryWindow: `--since ${startedAt} --until ${iso(new Date(Date.now() + 300_000))}`, wakeBurstsSent: burstsDone, note: "billing may continue ~140 s after the last event; query to end+5min" });
}

async function runPin() {
  // Plan step 2 variant: one real message every 9 s per object, so no object reaches its idle window.
  const rooms = num("rooms", 2), seconds = num("seconds", 900), every = num("every", 9);
  const ticks = rooms * Math.floor(seconds / every);
  const p = project({ rooms, seconds, upgrades: rooms, pings: 0, realMsgs: ticks });
  gate(p, seconds);
  need(); await preflight();
  const startedAt = iso();
  const tabs = Array.from({ length: rooms }, (_, i) => openTab(`pin-${runId}-${i}`));
  await Promise.all(tabs.map((t) => t.ready));
  const stop = await hold(seconds, tabs);
  const timer = setInterval(() => tabs.forEach((t) => msg(t, "tick")), every * 1000);
  console.log(`running ${seconds}s: ${rooms} objects, one tick every ${every}s each ...`);
  await sleep(seconds * 1000);
  clearInterval(timer); stop();
  await sleep(2000);
  finish({ params: { rooms, seconds, everyS: every }, startedAt, queryWindow: `--since ${startedAt} --until ${iso(new Date(Date.now() + 300_000))}` });
}

async function runRatio() {
  // Plan step 3: K real messages on one socket; compare the DO request metric against the exact count sent.
  const K = num("messages", 2000), rate = num("rate", 25);
  const seconds = Math.ceil(K / rate) + 5;
  const p = project({ rooms: 1, seconds, upgrades: 1, pings: 0, realMsgs: K });
  gate(p, seconds);
  need(); await preflight();
  const startedAt = iso();
  const t = openTab(`ratio-${runId}`); await t.ready;
  const stop = await hold(seconds, [t]);
  for (let i = 0; i < K; i++) { msg(t, "tick"); if ((i + 1) % rate === 0) await sleep(1000); }
  await sleep(3000); stop(); await sleep(2000);
  finish({ params: { messages: K, ratePerS: rate }, startedAt, queryWindow: `--since ${startedAt} --until ${iso(new Date(Date.now() + 300_000))}`, expect: "1 upgrade + K messages + 1 close; ~K DO requests = quota counts messages 1:1; ~K/20 = 20:1 applies to the metric" });
}

async function runIdle() {
  // Plan step 4a: one socket per client-ping interval (0 = fully silent), record when Cloudflare closes each.
  const intervals = String(flags.intervals ?? "0,30,60,120,240,480").split(",").map(Number);
  const seconds = num("seconds", 1200);
  const pings = intervals.reduce((s, i) => s + (i ? Math.floor(seconds / i) : 0), 0);
  const p = project({ rooms: 1, seconds, upgrades: intervals.length, pings, realMsgs: 0 });
  gate(p, seconds);
  need(); await preflight();
  const room = `idle-${runId}`;
  const tabs = intervals.map(() => openTab(room));
  await Promise.all(tabs.map((t) => t.ready));
  const stop = await hold(seconds, tabs);
  const timers = tabs.map((t, i) => intervals[i] && setInterval(() => ping(t), intervals[i] * 1000));
  console.log(`holding ${intervals.length} sockets up to ${seconds}s; client ping intervals (s): ${intervals.join(", ")}`);
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000 && tabs.some((t) => !t.closed)) await sleep(1000);
  const result = tabs.map((t, i) => ({ pingIntervalS: intervals[i], closedByCloudflare: !!t.closed, afterS: t.closed?.atS ?? null, code: t.closed?.code ?? null, reason: t.closed?.reason ?? null, heldS: Math.round((Date.now() - t.openedAt) / 1000) }));
  timers.forEach((x) => x && clearInterval(x)); stop();
  console.table(result);
  await sleep(1000);
  finish({ params: { intervals, seconds }, result });
}

async function runIp() {
  // Plan step 4b: is CF-Connecting-IP present? Run against `wrangler dev --local` and against the deployed Worker.
  need();
  const r = await fetch(u("/ip"));
  console.log(r.status, JSON.stringify(await r.json()), `target=${base}`);
}

async function runSmoke() {
  // Local check: refusal, attach, keepalive auto-response, join/roster, leave, close.
  const bad = await fetch(u("/check", {}, secret + "x"));
  const badWs = await new Promise((res) => { const w = new WebSocket(u("/ws", { room: "smoke" }, "wrong").replace(/^http/, "ws")); w.onopen = () => res("OPENED(bad)"); w.onerror = () => res("refused"); });
  const ok = [];
  const check = (n, c) => (ok.push(c), console.log(`${c ? "PASS" : "FAIL"} ${n}`));
  check("wrong secret on /check is 403", bad.status === 403);
  check("wrong secret on /ws upgrade refused", badWs === "refused");
  gate(project({ rooms: 1, seconds: 10, upgrades: 3, pings: 3, realMsgs: 8 }), 10);
  need(); await preflight();
  const a = openTab("smoke-" + runId), b = openTab("smoke-" + runId), c = openTab("smoke-" + runId);
  await Promise.all([a.ready, b.ready, c.ready]);
  ping(a); await sleep(500);
  check("keepalive ping answered with pong", got.pong === 1);
  msg(a, "join", { name: "a" }); await sleep(300);
  msg(b, "join", { name: "b" }); await sleep(300);
  check("roster has 2 members for both", a.roster?.length === 2 && b.roster?.length === 2);
  check("lastSeen present for a pinged member", a.roster?.some((m) => typeof m.lastSeen === "number"));
  msg(c, "tick"); await sleep(300);
  check("tick acked", got.ack === 1);
  msg(b, "leave"); await sleep(300);
  check("roster drops to 1 after leave", a.roster?.length === 1);
  b.ws.close(1000); await sleep(300);
  a.ws.close(1000); c.ws.close(1000); await sleep(300);
  check("sockets closed cleanly", [a, b, c].every((t) => t.closed?.code === 1000 || t.closed === null));
  finish({ smoke: ok.every(Boolean) ? "ALL PASS" : "FAILURES" });
  process.exit(ok.every(Boolean) ? 0 : 1);
}

// ---------- metrics (GraphQL Analytics API) ----------
// Needs CLOUDFLARE_API_TOKEN (custom token: Account > Account Analytics > Read) and CLOUDFLARE_ACCOUNT_ID.
// Field names for the DO datasets are not on the docs page, so they are discovered by introspection.
async function gql(query) {
  const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ query }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errors) throw new Error(`GraphQL ${r.status}: ${JSON.stringify(j.errors ?? j)}`);
  return j.data;
}
const named = (t) => (t.name ? t.name : named(t.ofType));
const TYPE = "name kind ofType{name kind ofType{name kind ofType{name kind}}}";
async function fieldsOf(typeName) {
  const d = await gql(`{__type(name:"${typeName}"){fields{name type{${TYPE}}} inputFields{name type{${TYPE}}}}}`);
  return [...(d.__type?.fields ?? []), ...(d.__type?.inputFields ?? [])];
}
async function datasetShape(ds) {
  const acct = (await fieldsOf("Account")).find((f) => f.name === ds);
  if (!acct) throw new Error(`dataset ${ds} not in schema`);
  const top = await fieldsOf(named(acct.type));
  const shape = {};
  for (const part of ["sum", "max", "dimensions"]) {
    const f = top.find((x) => x.name === part);
    shape[part] = f ? (await fieldsOf(named(f.type))).filter((x) => ["SCALAR"].includes(x.type.kind === "NON_NULL" ? x.type.ofType.kind : x.type.kind)).map((x) => x.name) : [];
  }
  return shape;
}
async function runMetrics() {
  if (!process.env.CLOUDFLARE_API_TOKEN) die("CLOUDFLARE_API_TOKEN not set (needs Account > Account Analytics > Read)");
  const acc = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  if (!/^[0-9a-f]{32}$/.test(acc)) die("CLOUDFLARE_ACCOUNT_ID must be the 32-hex account id");
  const datasets = ["durableObjectsPeriodicGroups", "durableObjectsInvocationsAdaptiveGroups"];
  if (flags.introspect) {
    for (const ds of datasets) console.log(ds, JSON.stringify(await datasetShape(ds), null, 1));
    return;
  }
  const since = flags.since, until = flags.until ?? iso();
  if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(since ?? "") || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(until)) die("--since and --until must be ISO UTC, e.g. 2026-11-22T10:00:00Z");
  const want = ["datetimeHour", "datetimeFifteenMinutes", "namespaceId", "scriptName"];
  for (const ds of datasets) {
    const s = await datasetShape(ds);
    const dims = s.dimensions.filter((d) => want.includes(d));
    const sel = [dims.length ? `dimensions{${dims.join(" ")}}` : "", s.sum.length ? `sum{${s.sum.join(" ")}}` : "", s.max.length ? `max{${s.max.join(" ")}}` : ""].join(" ");
    const d = await gql(`{viewer{accounts(filter:{accountTag:"${acc}"}){${ds}(limit:1000,filter:{datetime_geq:"${since}",datetime_leq:"${until}"}){${sel}}}}}`);
    const rows = d.viewer.accounts[0][ds];
    console.log(`== ${ds}: ${rows.length} rows (all Workers on this account unless a dimension separates them)`);
    console.log(JSON.stringify(rows, null, 1));
    const tot = {};
    for (const r of rows) for (const [k, v] of Object.entries(r.sum ?? {})) tot[k] = (tot[k] ?? 0) + (typeof v === "number" ? v : 0);
    console.log("totals of sum{}:", JSON.stringify(tot));
    const wakes = num("wakes", 0);
    if (wakes && tot.duration !== undefined) console.log(`duration total ${tot.duration} / ${wakes} wakes = ${(tot.duration / wakes).toFixed(4)} per wake (check field unit in the dashboard before trusting GB-s)`);
  }
}

const modes = { wakes: runWakes, pin: runPin, ratio: runRatio, idle: runIdle, ip: runIp, smoke: runSmoke, metrics: runMetrics };
if (!modes[mode]) die(`mode must be one of: ${Object.keys(modes).join(" ")}`);
await modes[mode]();
process.exit(0);
