#!/usr/bin/env node
// SPIKE-DO behavioural stress suite (throwaway). Node 24 built-ins only. Needs the instrumented worker.ts
// (info/who/echo/att/close messages). Usage: see README "Stress suite". Secret: env SPIKE_SECRET, never printed.
// Nothing here uses the Cloudflare API or reads wrangler credentials; it only opens WebSockets to --base/SPIKE_BASE.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";

// Same limits, ledger file and 25% cap as drive.mjs (free plan, verified against Cloudflare docs 2026-11-22).
const LIMITS = { doRequests: 100_000, workerRequests: 100_000, gbs: 13_000 };
const CAP = 0.25, SUITE_TARGET = 0.15, GB = 0.125, WAKE_S = 10;
const MAX_SUITE_S = 3600;

const argv = process.argv.slice(2);
const cmd = argv[0];
const flags = Object.fromEntries(argv.slice(1).flatMap((a, i, all) => (a.startsWith("--") ? [[a.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? true : all[i + 1]]] : [])));
const num = (k, d) => (flags[k] === undefined ? d : Number(flags[k]));
const list = (k, d) => String(flags[k] ?? d).split(",").map(Number);
const secret = process.env.SPIKE_SECRET ?? "";
const base = String(flags.base ?? process.env.SPIKE_BASE ?? "").replace(/\/$/, "");
const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]?/.test(base);
const runId = randomBytes(3).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const redact = (s) => (secret ? String(s).split(secret).join("***") : String(s));
const say = (...a) => console.log(redact(a.join(" ")));
const die = (m) => (console.error("refused: " + redact(m)), process.exit(2));
const room = (n) => `st-${runId}-${n}`.slice(0, 40);
const pct = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : null);
const stats = (a) => ({ n: a.length, p50: r1(pct(a, 50)), p95: r1(pct(a, 95)), max: r1(a.length ? Math.max(...a) : null) });
const r1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const KA = num("keepalive", 10); // client keepalive seconds on every Conn; 0 = silent. Real Cloudflare drops silent sockets (1006) every ~5 min.
const MAX_DROPS = num("max-drops", 3); // unexpected 1006 drops tolerated per test before it FAILs
const kaMsgs = (c, socks, seconds) => (c.ka > 0 ? Math.ceil((socks * seconds) / c.ka) : 0);
const bill = (wakes, activeS) => (wakes * WAKE_S + activeS) * GB; // pessimistic GB-s

// poll a condition until a deadline; never a fixed short sleep
async function until(cond, ms, every = 100) {
  const end = now() + ms;
  for (;;) {
    if (await cond()) return true;
    if (now() > end) return false;
    await sleep(every);
  }
}

// ---------- counters (actual, printed next to the projection) ----------
const cnt = { upgrades: 0, msgs: 0, pings: 0, closes: 0 };
let scope = new Set(); // connections of the running test, force-closed at its end
// An unexpected 1006 is a Cloudflare edge drop, not a test result. sample() reruns the work on fresh sockets.
class Drop extends Error {}
const als = new AsyncLocalStorage(); // the sample's own sockets
let drops = 0; // per test, reset by main
const lostIn = (set) => [...set].some((c) => c.closed?.code === 1006 && !c.closing && !c.measured);
async function sample(fn) {
  for (;;) {
    const set = new Set(); let r, err;
    try { r = await als.run(set, fn); } catch (e) { err = e; }
    const lost = err instanceof Drop || lostIn(set); // a lost socket taints any outcome, pass or fail
    for (const c of set) c.close(1000, true);
    if (!lost) { if (err) throw err; return r; }
    if (++drops > MAX_DROPS) throw new Error(`${drops} unexpected 1006 drops (bound ${MAX_DROPS}); no trustworthy sample`);
    say(`  drop ${drops}/${MAX_DROPS}: unexpected 1006, rerunning the sample on fresh sockets`);
  }
}
const closeScope = () => {
  for (const c of scope) c.close(1000, true);
  scope = new Set();
};

// ---------- connection wrapper ----------
const wsUrl = (path, q) => `${base}${path}?${new URLSearchParams({ ...q, k: secret })}`.replace(/^http/, "ws");
class Conn {
  // o.ka: keepalive seconds (default --keepalive). o.measured: this socket's close, 1006 included, is the result.
  constructor(r, o = {}) {
    this.room = r; this.id = null; this.roster = null; this.rosterN = 0; this.closed = null; this.pongs = 0; this.sent = 0;
    this.ka = o.ka ?? KA; this.measured = !!o.measured; this.closing = false;
    this.w = new Set(); this.closedP = new Promise((res) => (this._cr = res)); scope.add(this); als.getStore()?.add(this);
  }
  #dead(why) { return this.closed?.code === 1006 && !this.closing && !this.measured ? new Drop("socket dropped code=1006") : new Error(why ?? `socket closed code=${this.closed?.code}`); }
  open() {
    cnt.upgrades++;
    const ws = (this.ws = new WebSocket(wsUrl("/ws", { room: this.room })));
    ws.addEventListener("message", (e) => this.#on(e.data));
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason, clean: e.wasClean, at: now() };
      clearInterval(this.kt);
      for (const w of this.w) (clearTimeout(w.t), w.rej(this.#dead()));
      this.w.clear(); this._cr(this.closed);
    });
    return new Promise((res, rej) => {
      ws.addEventListener("open", () => { if (this.ka > 0) this.kt = setInterval(() => this.send("ping"), this.ka * 1000); res(this); }, { once: true });
      ws.addEventListener("close", () => rej(this.#dead("closed before open")), { once: true });
    });
  }
  #on(data) {
    let m;
    if (data === "pong") (this.pongs++, (m = { t: "pong" }));
    else try { m = JSON.parse(data); } catch { return; }
    if (m.t === "roster") (this.roster = m, this.rosterN++, (this.rosterAt = now()));
    for (const w of [...this.w]) if (w.pred(m)) (clearTimeout(w.t), this.w.delete(w), w.res(m));
  }
  waitFor(pred, ms, what = "message") {
    return new Promise((res, rej) => {
      if (this.closed) return rej(this.#dead());
      const w = { pred, res, rej, t: setTimeout(() => (this.w.delete(w), rej(new Error(`timeout ${ms}ms waiting for ${what}`))), ms) };
      this.w.add(w);
    });
  }
  send(x) {
    if (this.ws?.readyState !== 1) return false;
    const s = typeof x === "string" ? x : JSON.stringify(x);
    this.ws.send(s);
    cnt.msgs++; if (s === "ping") (cnt.pings++, this.sent++);
    return true;
  }
  async request(obj, type, ms = 20000) {
    const t0 = now();
    if (!this.send(obj)) throw this.#dead("socket not open"); // send first: a waiter left behind would reject unhandled
    const m = await this.waitFor((m) => m.t === type, ms, type); m._rtt = now() - t0; return m;
  }
  async ping(ms = 20000) {
    const t0 = now();
    if (!this.send("ping")) throw this.#dead("socket not open");
    const seq = this.sent; // pongs come back in order, so ours is pong number seq even with keepalive pings in flight
    await this.waitFor((m) => m.t === "pong" && this.pongs >= seq, ms, "pong"); return now() - t0;
  }
  async info() { const m = await this.request({ t: "info" }, "info"); this.id = m.att.id; return m; }
  async join(name) {
    await this.info();
    const p = this.waitFor((m) => m.t === "roster" && m.members.some((x) => x.id === this.id), 20000, "own roster");
    this.send({ t: "join", name }); this.name = name; this.joined = true; return p;
  }
  close(code = 1000, quiet = false) {
    this.closing = true; clearInterval(this.kt);
    if (this.ws && this.ws.readyState <= 1) { try { this.ws.close(code); cnt.closes++; } catch {} }
    if (quiet) scope.delete(this);
  }
}
const ids = (members) => members.map((m) => m.id).sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------- results ----------
const results = [];
// Buffered: a rerun attempt discards what the tainted attempt reported. main flushes with drops=<n>.
let pending = [];
const report = (id, name, verdict, detail, data) => pending.push({ id, name, verdict, detail, data });
function flush() {
  for (const r of pending) {
    results.push({ ...r, drops });
    say(`${r.verdict.padEnd(8)} ${r.id} ${r.name}: ${r.detail} drops=${drops}`);
    if (r.data) say("         " + JSON.stringify(r.data));
  }
  pending = [];
}

// ===================== T1 hibernation threshold =====================
const t1 = {
  id: "T1", name: "hibernation threshold",
  plan: (c) => { const g = c.ladder, cy = (x) => (x <= 30 ? c.cycles : x <= 60 ? Math.max(2, c.cycles - 2) : 2);
    return { socks: g.length, msgs: g.reduce((s, x) => s + cy(x) + 1, 0) + kaMsgs(c, 1, g.reduce((s, x) => s + x * cy(x), 0)), seconds: Math.max(...g.map((x) => x * cy(x))) + 30,
      gbs: g.reduce((s, x) => s + bill(cy(x) + 1, x < WAKE_S ? x * cy(x) : 0), 0) }; },
  async run(c) {
    const cy = (x) => (x <= 30 ? c.cycles : x <= 60 ? Math.max(2, c.cycles - 2) : 2);
    // keepalive pings run through every gap: auto-responses must not wake the object (T2 proves it, this row would show it)
    const rows = await Promise.all(c.ladder.map((g) => sample(async () => {
      const cn = await new Conn(room(`t1-${g}`)).open(); let prev = (await cn.info()).i, hib = 0; const n = cy(g);
      for (let k = 0; k < n; k++) { await sleep(g * 1000); const i = (await cn.info()).i; if (i !== prev) hib++; prev = i; }
      cn.close(); return { gapS: g, cycles: n, hibernated: hib };
    })));
    rows.sort((a, b) => a.gapS - b.gapS);
    let thr = null; // smallest gap such that it and every larger gap hibernated every time
    for (let k = rows.length - 1; k >= 0 && rows[k].hibernated === rows[k].cycles; k--) thr = rows[k].gapS;
    const early = rows.filter((r) => r.gapS <= 8 && r.hibernated > 0);
    const late = rows.filter((r) => r.gapS >= 15 && r.hibernated < r.cycles);
    const ok = thr !== null && thr <= 12 && !early.length && !late.length;
    report("T1", t1.name, ok ? "PASS" : thr === null ? "FAIL" : "MEASURED",
      `smallest reliably-hibernating gap = ${thr === null ? "none in ladder" : thr + " s"} (docs: 10 s idle)${early.length ? `; hibernated early at ${early.map((r) => r.gapS)} s` : ""}${late.length ? `; NOT hibernated at ${late.map((r) => r.gapS)} s` : ""}`, rows);
  },
};

// ===================== T2 auto-response does not wake =====================
const t2 = {
  id: "T2", name: "keepalive auto-response does not wake or pin",
  plan: (c) => ({ socks: 1, msgs: 4 + 12 + kaMsgs({ ka: c.ka2 }, 1, c.pingSeconds + 40) + 2, seconds: c.pingSeconds + 30, gbs: bill(3, 6) }),
  async run(c) {
    const cn = await new Conn(room("t2"), { ka: c.ka2 }).open(); await cn.join("t2");
    const a0 = await cn.info();
    // phase A: object awake, 2 pings/s for 6 s (inside the 10 s window)
    for (let k = 0; k < 12; k++) { await cn.ping(); await sleep(500); }
    const a1 = await cn.info();
    const awakeOk = a1.i === a0.i && a1.wakes - a0.wakes === 1;
    // phase B: only the Conn's own keepalive pings for pingSeconds, no real message; the object must still hibernate.
    // If the pings woke or pinned it, the instance would not change and wakes would not reset: FAIL. No other
    // keepalive helps here: the object has to survive the same client pings every other test sends.
    const sent0 = cn.sent; await sleep(c.pingSeconds * 1000);
    const sent = cn.sent - sent0;
    const b = await cn.info();
    await until(() => cn.pongs === cn.sent, 3000, 50); // pongs arrive in order; any unanswered ping is a failure
    const hibernated = b.i !== a1.i, wakesFresh = b.wakes === 1;
    const lastSeenFresh = b.lastSeen !== null && b.now - b.lastSeen < c.ka2 * 1000 + 2000 && b.lastSeen > a1.now;
    const enough = sent >= Math.floor(c.pingSeconds / c.ka2) - 1; // not vacuous: pings really flowed through the idle phase
    const ok = awakeOk && hibernated && wakesFresh && lastSeenFresh && enough && cn.pongs === cn.sent;
    report("T2", t2.name, ok ? "PASS" : "FAIL",
      `awake phase: 12 pings, wakes delta ${a1.wakes - a0.wakes} (want 1 = the info probe), same instance=${a1.i === a0.i}; ` +
      `${c.pingSeconds}s phase: ${sent} keepalive pings every ${c.ka2} s, hibernated=${hibernated}, wakes on new instance=${b.wakes} (want 1), lastSeen age ${b.now - b.lastSeen} ms (survived hibernation=${b.lastSeen !== null}), pongs ${cn.pongs}/${cn.sent}`);
    cn.close();
  },
};

// ===================== T3 pinning cliff =====================
const t3 = {
  id: "T3", name: "pinning cliff",
  plan: (c) => ({ socks: c.pinIntervals.length, msgs: c.pinIntervals.reduce((s, x) => s + Math.floor(c.pinSeconds / x) + 1, 0) + kaMsgs(c, c.pinIntervals.length, c.pinSeconds + 20), seconds: c.pinSeconds + 30,
    gbs: c.pinIntervals.reduce((s, x) => s + bill(1, x < WAKE_S ? c.pinSeconds : (c.pinSeconds / x) * WAKE_S), 0) }),
  async run(c) {
    const rows = await Promise.all(c.pinIntervals.map((every) => sample(async () => {
      const cn = await new Conn(room(`t3-${every}`)).open(); const seen = []; let ticks = 0;
      const t0 = now();
      while (now() - t0 < c.pinSeconds * 1000) { const m = await cn.request({ t: "tick" }, "ack"); ticks++; seen.push(m.i); await sleep(every * 1000); }
      cn.close(); return { everyS: every, ticks, instances: new Set(seen).size };
    })));
    rows.sort((a, b) => a.everyS - b.everyS);
    const pinned = rows.filter((r) => r.instances === 1);
    const cliff = rows.find((r) => r.instances > 1)?.everyS ?? null;
    const sane = rows.filter((r) => r.everyS <= 8).every((r) => r.instances === 1) && rows.filter((r) => r.everyS >= 12).every((r) => r.instances >= r.ticks * 0.8);
    report("T3", t3.name, sane ? "PASS" : "FAIL", `one instance kept alive at every ${pinned.map((r) => r.everyS)} s; first interval with a new instance: ${cliff ?? "none"} s (docs cliff: 10 s)`, rows);
  },
};

// ===================== T4 state across hibernation =====================
const t4 = {
  id: "T4", name: "attachments, roster and lastSeen survive hibernation",
  plan: (c) => ({ socks: c.n4, msgs: c.n4 * 5 + 8 + kaMsgs(c, c.n4, 2 * c.silence + 60), seconds: 2 * c.silence + 60, gbs: bill(2 * c.n4 + 4, 0) }),
  async run(c) {
    const N = c.n4, J = Math.ceil((N * 3) / 4);
    const cs = []; for (let i = 0; i < N; i++) cs.push(await new Conn(room("t4")).open());
    const want = new Map(); // id -> {name,padLen}
    for (const [i, cn] of cs.entries()) {
      await cn.info(); await cn.request({ t: "att", n: 300 + i }, "att");
      if (i < J) await cn.join("n" + i);
      want.set(cn.id, { name: i < J ? "n" + i : "", padLen: 300 + i, joined: i < J });
    }
    for (const cn of cs) await cn.ping();
    const problems = [];
    const check = async (label, expectIds, prevLastSeen) => {
      const w = await cs[0].request({ t: "who" }, "who");
      const got = ids(w.members);
      if (!same(got, [...expectIds].sort())) problems.push(`${label}: roster ids differ (got ${got.length}, want ${expectIds.length})`);
      if (new Set(got).size !== got.length) problems.push(`${label}: duplicate member`);
      for (const m of w.members) {
        if (m.name !== want.get(m.id)?.name) problems.push(`${label}: name mismatch`);
        if (m.lastSeen === null) problems.push(`${label}: lastSeen null`);
        else {
          // Silent sockets must keep lastSeen exactly. With keepalive it legitimately advances, so it must never go
          // backwards or null (a reset would) and must be fresh. T2 covers "survives hibernation" with exact checks.
          const p = prevLastSeen?.get(m.id);
          if (p !== undefined && (c.ka > 0 ? m.lastSeen < p : m.lastSeen !== p)) problems.push(`${label}: lastSeen ${c.ka > 0 ? "went backwards" : "changed"} across wake`);
          if (c.ka > 0 && w.now - m.lastSeen > c.ka * 1000 + 3000) problems.push(`${label}: lastSeen stale (${w.now - m.lastSeen} ms)`);
        }
      }
      for (const cn of cs) if (!cn.closed) {
        const f = await cn.info(); const a = f.att, e = want.get(cn.id);
        if (a.id !== cn.id || a.name !== e.name || a.padLen !== e.padLen || a.joined !== e.joined) problems.push(`${label}: attachment differs for a socket`);
        if (Object.keys(a).some((k) => !["id", "name", "joined", "pad", "padLen"].includes(k))) problems.push(`${label}: attachment holds extra keys`);
      }
      return new Map(w.members.map((m) => [m.id, m.lastSeen]));
    };
    const joinedIds = () => cs.filter((x) => !x.closed && want.get(x.id).joined).map((x) => x.id);
    const before = await cs[0].request({ t: "who" }, "who"); const ls0 = new Map(before.members.map((m) => [m.id, m.lastSeen]));
    await sleep(c.silence * 1000);
    const w1 = await cs[0].request({ t: "who" }, "who"); const woke1 = w1.i !== before.i;
    const ls1 = await check("cycle1", joinedIds(), ls0);
    // cycle 2: change membership (leave + abrupt close), then hibernate again, then verify
    cs[1].send({ t: "leave" }); want.get(cs[1].id).joined = false; await sleep(300);
    const gone = cs[2]; gone.close(); await gone.closedP; want.delete(gone.id);
    await until(async () => (await cs[0].request({ t: "who" }, "who")).members.length === joinedIds().length, 15000, 500);
    const mid = await cs[0].request({ t: "who" }, "who"); const ls2 = new Map(mid.members.map((m) => [m.id, m.lastSeen]));
    await sleep(c.silence * 1000);
    const w2 = await cs[0].request({ t: "who" }, "who"); const woke2 = w2.i !== mid.i;
    await check("cycle2", joinedIds(), ls2);
    const ok = !problems.length && woke1 && woke2;
    report("T4", t4.name, ok ? "PASS" : !problems.length ? "MEASURED" : "FAIL",
      `${N} sockets (${J} joined), ${c.silence}s silence x2; instance changed cycle1=${woke1} cycle2=${woke2}${!woke1 || !woke2 ? " (did not cross hibernation: inconclusive)" : ""}; problems=${problems.length ? problems.join(" | ") : "none"}`);
    cs.forEach((x) => x.close());
  },
};

// ===================== T5 convergence under churn =====================
async function settle(slots, expectIds, ms) {
  // every open socket's last pushed roster (joined ones) must equal expectIds
  return until(() => slots.every((s) => !s.cn || s.cn.closed || !s.joined || (s.cn.roster && same(ids(s.cn.roster.members), expectIds))), ms, 150);
}
const t5 = {
  id: "T5", name: "convergence under join/leave churn at the member cap",
  plan: (c) => { const ops = Math.ceil(c.n5 * c.churnSeconds * 3.5); return { socks: c.n5 * 2, msgs: ops + c.n5 * 3 + kaMsgs(c, c.n5, c.churnSeconds + 60), seconds: c.churnSeconds + 60, gbs: bill(3, c.churnSeconds) }; },
  async run(c) {
    const N = c.n5; const slots = Array.from({ length: N }, (_, i) => ({ i, cn: null, joined: false }));
    for (const s of slots) { s.cn = await new Conn(room("t5")).open(); }
    const end = now() + c.churnSeconds * 1000; let ops = 0, drops = 0;
    await Promise.all(slots.map(async (s) => {
      while (now() < end) {
        await sleep(rnd(100, 500)); const op = pick(["join", "join", "leave", "leave", "drop", "double"]); ops++;
        try {
          if (op === "join" || op === "double") { s.cn.send({ t: "join", name: "s" + s.i }); if (op === "double") s.cn.send({ t: "join", name: "s" + s.i }); s.joined = true; }
          else if (op === "leave") { s.cn.send({ t: "leave" }); s.joined = false; }
          else { // drop: replace the socket; order of open/close randomised
            const old = s.cn; drops++; s.joined = false;
            if (Math.random() < 0.5) { old.close(); s.cn = await new Conn(room("t5")).open(); } else { const p = new Conn(room("t5")).open(); old.close(); s.cn = await p; }
            if (Math.random() < 0.7) { s.cn.send({ t: "join", name: "s" + s.i }); s.joined = true; }
          }
        } catch { /* a racing drop; the next op repairs the slot */ }
      }
    }));
    // quiescent: gather truth from the server's attachments, then compare with every socket's view
    await sleep(1000);
    const infos = await Promise.all(slots.map((s) => s.cn.info()));
    const truth = infos.filter((m) => m.att.joined).map((m) => m.att.id).sort();
    const beliefOk = slots.every((s, k) => s.joined === infos[k].att.joined);
    const settled = await settle(slots, truth, 20000);
    const who = await Promise.all(slots.map((s) => s.cn.request({ t: "who" }, "who")));
    const whoOk = who.every((w) => same(ids(w.members), truth) && new Set(ids(w.members)).size === w.members.length);
    const sockets = infos[0].sockets;
    const ok = beliefOk && settled && whoOk;
    report("T5", t5.name, ok ? "PASS" : "FAIL", `${N} slots, ${ops} ops (${drops} reconnects) in ${c.churnSeconds}s; final members=${truth.length}; client belief==server attachments=${beliefOk}; last push exact on every joined socket=${settled}; who exact on all ${N}=${whoOk}; live sockets on object=${sockets} (want ${N})${sockets !== N ? " GHOST SOCKETS" : ""}`);
    slots.forEach((s) => s.cn.close());
  },
};

// ===================== T6 abrupt death =====================
const t6 = {
  id: "T6", name: "abrupt client death vs roster",
  plan: (c) => ({ socks: 3, msgs: 30 + Math.ceil(c.stopSeconds / 10) * 2 + Math.ceil(c.stopSeconds / 2) + 40 + kaMsgs(c, 1, c.stopSeconds + 150), seconds: c.stopSeconds + 150, gbs: bill(12, 0) }),
  async run(c) {
    const kids = [];
    const killAll = () => kids.forEach((k) => { try { k.kill("SIGKILL"); } catch {} });
    process.once("exit", killAll);
    const spawnKid = (r, name) => new Promise((res, rej) => {
      cnt.upgrades++; cnt.msgs += 4; // child traffic is counted pessimistically up front, pings added below
      const k = spawn(process.execPath, [fileURLToPath(import.meta.url), "_child", "--room", r, "--name", name, "--base", base], { stdio: ["pipe", "pipe", "ignore"], env: process.env });
      kids.push(k); let buf = "";
      k.stdout.on("data", (d) => { buf += d; const m = buf.match(/READY (\S+)/); if (m) res({ k, id: m[1] }); });
      k.on("exit", () => rej(new Error("child exited before READY")));
      setTimeout(() => rej(new Error("child READY timeout")), 30000);
    });
    try {
      const r = room("t6"); const obs = await new Conn(r).open(); await obs.join("observer");
      const poll = async () => obs.request({ t: "who" }, "who");
      // phase 1: SIGKILL (kernel closes the TCP connection, like a browser crash)
      const k1 = await spawnKid(r, "kid1");
      await until(async () => (await poll()).members.some((m) => m.id === k1.id), 15000, 500);
      const tk = now(); k1.k.kill("SIGKILL");
      const gone1 = await until(async () => !(await poll()).members.some((m) => m.id === k1.id), c.killSeconds * 1000, 1000);
      const killMs = gone1 ? Math.round(now() - tk) : null;
      // phase 2: SIGSTOP (socket stays open, no pings, no FIN: like a sleeping laptop or lost network)
      const k2 = await spawnKid(r, "kid2");
      await until(async () => (await poll()).members.some((m) => m.id === k2.id), 15000, 500);
      await sleep(6000); k2.k.kill("SIGSTOP"); const ts = now(); const ages = []; let goneStop = null;
      while (now() - ts < c.stopSeconds * 1000) {
        await sleep(10000); const w = await poll(); const m = w.members.find((x) => x.id === k2.id);
        if (!m) { goneStop = Math.round(now() - ts); break; }
        ages.push([Math.round((now() - ts) / 1000), m.lastSeen === null ? null : Math.round((w.now - m.lastSeen) / 1000)]);
      }
      report("T6", t6.name, gone1 ? "PASS" : "FAIL",
        `SIGKILL: dropped from roster after ${killMs ?? `never (${c.killSeconds}s)`} ms. SIGSTOP (silent death): ${goneStop === null ? `NOT dropped in ${c.stopSeconds} s, so removal needs a lastSeen/staleness rule` : `dropped after ${goneStop} ms`}; [elapsed s, lastSeen age s] = ${JSON.stringify(ages)}`);
      cnt.pings += 0; obs.close();
    } finally { killAll(); }
  },
};

// ===================== T7 limits =====================
const t7 = {
  id: "T7", name: "attachment, message and close-code limits",
  plan: (c) => ({ socks: 24, msgs: 80 + 24, seconds: 120, gbs: bill(24, 0) }),
  async run(c) {
    const out = {};
    // a. attachment size: binary search the largest accepted pad; confirm a rejected set leaves the old value
    let cn = await new Conn(room("t7a")).open(); await cn.info();
    let lo = 0, hi = 20000; const tried = { 300: (await cn.request({ t: "att", n: 300 }, "att")).ok };
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; const r = await cn.request({ t: "att", n: mid }, "att"); tried[mid] = r.ok; if (r.ok) lo = mid; else (hi = mid, (out.attErr = r.err)); }
    const last = await cn.info(); out.attachment = { maxPadAccepted: lo, firstRejected: hi, overheadBytes: 16384 - lo, designEntryOK: tried[300] ?? "n/a", afterRejectPadLen: last.att.padLen, socketAlive: !cn.closed, docLimit: 16384 };
    cn.close();
    // b. message sizes
    const mk = (n) => randomBytes(Math.ceil((n * 3) / 4)).toString("base64").slice(0, n);
    const sizes = [12288, 12289, 16384, 65536, 990_000];
    out.roundTrip = [];
    for (const n of sizes) {
      cn = await new Conn(room("t7b")).open(); const d = mk(n);
      try { const m = await cn.request({ t: "echo", d }, "echo", 30000); out.roundTrip.push({ dLen: n, ok: m.d === d, rttMs: r1(m._rtt) }); }
      catch (e) { out.roundTrip.push({ dLen: n, ok: false, err: e.message }); }
      cn.close();
    }
    const over = [1_048_576 + 1, 2 * 1_048_576, 4 * 1_048_576, 32 * 1_048_576 + 1, ...(flags.big ? [32 * 1_048_576 - 20] : [])];
    out.overLimit = [];
    for (const n of over) {
      cn = await new Conn(room("t7c"), { measured: true }).open(); const body = JSON.stringify({ t: "echo", d: "a".repeat(n - 20) });
      const p = cn.waitFor((m) => m.t === "big", 60000, "big").then((m) => `server saw ${m.len} chars`, (e) => e.message);
      cn.ws.send(body); cnt.msgs++; const res = await Promise.race([p, cn.closedP.then(() => null)]); await sleep(300);
      out.overLimit.push({ bytes: body.length, result: res ?? "closed", close: cn.closed ? { code: cn.closed.code, reason: cn.closed.reason } : null }); cn.close();
    }
    // c. close codes, server initiated and client initiated
    out.serverClose = {}; out.clientClose = {};
    for (const code of [1000, 1001, 1008, 1009, 1011, 1012, 3000, 4000, 4008, 4999]) {
      cn = await new Conn(room("t7d"), { measured: true }).open(); await cn.info(); cn.send({ t: "close", code, reason: "t" });
      await Promise.race([cn.closedP, cn.waitFor((m) => m.t === "close", 5000).catch(() => null)]); await sleep(300);
      out.serverClose[code] = cn.closed ? cn.closed.code : "no close (" + (cn.last ?? "server refused") + ")"; cn.close();
    }
    for (const code of [1000, 1001, 1008, 1009, 1012, 3000, 4000, 4008, 4999]) {
      cn = await new Conn(room("t7e"), { measured: true }).open(); await cn.info();
      try { cn.ws.close(code, "t"); cnt.closes++; await Promise.race([cn.closedP, sleep(8000)]); out.clientClose[code] = cn.closed ? { seen: cn.closed.code, clean: cn.closed.clean } : "no close seen"; }
      catch (e) { out.clientClose[code] = "client refused: " + e.name; }
    }
    const rt = out.roundTrip.find((x) => x.dLen === 12288);
    const ok = rt?.ok && out.attachment.maxPadAccepted > 16000 && out.attachment.maxPadAccepted <= 16384 && out.attachment.socketAlive;
    report("T7", t7.name, ok ? "PASS" : "FAIL", `attachment max pad ${out.attachment.maxPadAccepted} B of 16384 (design entry 300 B ok=${out.attachment.designEntryOK}); 12288-byte d round trip ok=${rt?.ok}`, out);
  },
};

// ===================== T8 cold vs warm latency =====================
const t8 = {
  id: "T8", name: "cold vs warm latency",
  plan: (c) => ({ socks: c.n8 + 1, msgs: c.n8 * c.cyc8 * 3 + 60 + 60 + kaMsgs(c, c.n8, c.cyc8 * (c.silence + 2) + 40) + kaMsgs(c, 1, 40), seconds: c.cyc8 * (c.silence + 2) + 40, gbs: bill(c.n8 * c.cyc8 + 1, 12) }),
  async run(c) {
    // each socket's samples are local to its attempt, merged only when the attempt completes
    const per = await Promise.all(Array.from({ length: c.n8 }, (_, k) => sample(async () => {
      const coldTick = [], coldPing = [], notCold = [];
      const cn = await new Conn(room(`t8-${k}`)).open(); let prev = (await cn.request({ t: "tick" }, "ack")).i;
      for (let j = 0; j < c.cyc8; j++) {
        await sleep(c.silence * 1000);
        const p = await cn.ping(); const t = await cn.request({ t: "tick" }, "ack");
        if (t.i !== prev) (coldTick.push(t._rtt), coldPing.push(p)); else notCold.push(t._rtt); prev = t.i;
      }
      cn.close(); return { coldTick, coldPing, notCold };
    })));
    const coldTick = per.flatMap((x) => x.coldTick), coldPing = per.flatMap((x) => x.coldPing), notCold = per.flatMap((x) => x.notCold);
    const { warmTick, warmPing } = await sample(async () => {
      const w = await new Conn(room("t8w")).open(); await w.request({ t: "tick" }, "ack"); const warmTick = [], warmPing = [];
      for (let k = 0; k < 100; k++) { warmTick.push((await w.request({ t: "tick" }, "ack"))._rtt); warmPing.push(await w.ping()); await sleep(100); }
      w.close(); return { warmTick, warmPing };
    });
    const data = { coldTickMs: stats(coldTick), warmTickMs: stats(warmTick), pingAfterSilenceMs: stats(coldPing), warmPingMs: stats(warmPing), silentButNotCold: notCold.length };
    report("T8", t8.name, "MEASURED", `cold tick p50/p95/max ${data.coldTickMs.p50}/${data.coldTickMs.p95}/${data.coldTickMs.max} ms vs warm ${data.warmTickMs.p50}/${data.warmTickMs.p95}/${data.warmTickMs.max} ms; cold samples ${coldTick.length} (+${notCold.length} silent-but-not-evicted excluded)`, data);
  },
};

// ===================== T9 fan-out =====================
const t9 = {
  id: "T9", name: "roster fan-out at the member cap",
  plan: (c) => ({ socks: c.n9, msgs: c.n9 * 3 + c.events9 + kaMsgs(c, c.n9, 40 + c.events9), seconds: 40 + c.events9, gbs: bill(2, 15) }),
  async run(c) {
    const N = c.n9; const cs = []; for (let i = 0; i < N; i++) cs.push(await new Conn(room("t9")).open());
    for (const [i, cn] of cs.entries()) await cn.join("m" + i);
    await sleep(500); const actor = cs[0]; const per = [], all = []; let dup = 0, miss = 0, bytes = 0;
    for (let e = 0; e < c.events9; e++) {
      const leaving = e % 2 === 0, want = leaving ? N - 1 : N; const recips = leaving ? cs.slice(1) : cs;
      const before = recips.map((x) => x.rosterN); const t0 = now();
      const got = recips.map((x) => x.waitFor((m) => m.t === "roster" && m.members.length === want, 20000).then((m) => (bytes = JSON.stringify(m).length, now() - t0), () => null));
      actor.send({ t: leaving ? "leave" : "join", name: "m0" });
      const lat = await Promise.all(got); await sleep(300);
      lat.forEach((l) => (l === null ? miss++ : per.push(l))); if (lat.every((l) => l !== null)) all.push(Math.max(...lat));
      recips.forEach((x, k) => { if (x.rosterN - before[k] !== 1) dup++; });
    }
    cs.forEach((x) => x.close());
    const data = { perRecipientMs: stats(per), timeToAllMs: stats(all), rosterBytesAtCap: bytes, missed: miss, wrongCountDeliveries: dup };
    report("T9", t9.name, !miss && !dup ? "PASS" : "FAIL", `${N} sockets, ${c.events9} events: per-recipient p50/p95/max ${data.perRecipientMs.p50}/${data.perRecipientMs.p95}/${data.perRecipientMs.max} ms, to-all p95 ${data.timeToAllMs.p95} ms, roster ${bytes} B, missed=${miss}, extra-or-missing roster messages=${dup}`, data);
  },
};

// ===================== T11 reconnect storm =====================
const t11 = {
  id: "T11", name: "reconnect storm",
  plan: (c) => ({ socks: c.n11 * (1 + c.rounds), msgs: c.n11 * (1 + c.rounds) * 3 + kaMsgs(c, c.n11 * (1 + c.rounds), 12), seconds: c.rounds * 40 + 20, gbs: bill(c.rounds * 3, 10) }),
  async run(c) {
    const N = c.n11; const modes = ["drop-then-open", "open-then-drop", "simultaneous"]; const rows = [];
    let cs = []; for (let i = 0; i < N; i++) cs.push(await new Conn(room("t11")).open());
    await Promise.all(cs.map((x, i) => x.join("m" + i)));
    for (let r = 0; r < c.rounds; r++) {
      const mode = modes[r % 3], old = cs; const t0 = now(); let fresh;
      if (mode === "drop-then-open") { old.forEach((x) => x.close()); fresh = await Promise.all(old.map(() => new Conn(room("t11")).open())); }
      else if (mode === "open-then-drop") { fresh = await Promise.all(old.map(() => new Conn(room("t11")).open())); old.forEach((x) => x.close()); }
      else { const p = old.map(() => new Conn(room("t11")).open()); old.forEach((x) => x.close()); fresh = await Promise.all(p); }
      await Promise.all(fresh.map((x, i) => x.join("m" + i)));
      const truth = ids(fresh.map((x) => ({ id: x.id })));
      const settled = await until(() => fresh.every((x) => x.roster && same(ids(x.roster.members), truth)), 20000, 150); const ms = Math.round(now() - t0);
      const who = await Promise.all(fresh.map((x) => x.request({ t: "who" }, "who")));
      const exact = who.every((w) => same(ids(w.members), truth)); const info = await fresh[0].info();
      rows.push({ mode, convergedMs: settled ? ms : null, whoExact: exact, ghostMembers: who[0].members.filter((m) => !truth.includes(m.id)).length, liveSockets: info.sockets });
      cs = fresh;
    }
    cs.forEach((x) => x.close());
    const ok = rows.every((x) => x.convergedMs !== null && x.whoExact && x.ghostMembers === 0 && x.liveSockets === N);
    report("T11", t11.name, ok ? "PASS" : "FAIL", `${N} sockets x ${c.rounds} storms; ${rows.map((x) => `${x.mode} ${x.convergedMs}ms`).join(", ")}`, rows);
  },
};

// ===================== T10 watch (manual, run while redeploying) =====================
async function watch() {
  const N = num("sockets", 3), seconds = num("seconds", 900), pingS = num("ping", KA), r = `wa-${runId}`; // --ping 0 = silent
  const pings = pingS > 0 ? Math.ceil(seconds / pingS) : 0;
  if (seconds > MAX_SUITE_S) die("--seconds over the hard limit");
  gate([{ id: "watch", plan: { socks: N * 12, msgs: N * (pings + 12) * 2, seconds, gbs: bill(N * 12, 0) } }]);
  need(); await preflight();
  const t00 = now(); const log = (s) => say(`[${((now() - t00) / 1000).toFixed(1).padStart(7)}s ${new Date().toISOString().slice(11, 23)}] ${s}`);
  const hist = []; let stop = false; const conns = new Set();
  const finish = () => {
    stop = true; for (const c of conns) c.close(1000, true);
    const out = { mode: "watch", runId, seconds: Math.round((now() - t00) / 1000), slots: hist };
    say("---- WATCH SUMMARY ----"); say(JSON.stringify(out, null, 1)); process.exit(0);
  };
  process.on("SIGINT", finish); setTimeout(finish, seconds * 1000).unref?.();
  await Promise.all(Array.from({ length: N }, async (_, slot) => {
    const h = { slot, instances: [], closes: [] }; hist.push(h); let k = 0, lostAt = null;
    while (!stop) {
      const c = new Conn(r, { ka: pingS, measured: true }); conns.add(c); // the drop is the observation
      try {
        await c.open(); const info = await c.info(); await c.join("w" + slot);
        const down = lostAt === null ? null : Math.round(now() - lostAt);
        if (!h.instances.includes(info.i)) h.instances.push(info.i);
        log(`slot ${slot} UP instance=${info.i} wakes=${info.wakes} sockets=${info.sockets}${down === null ? "" : ` reconnected ${down} ms after close`}`);
        if (down !== null) h.closes[h.closes.length - 1].reconnectedAfterMs = down;
        lostAt = null; k = 0;
        await c.closedP;
        lostAt = c.closed.at; h.closes.push({ atS: Math.round((now() - t00) / 1000), code: c.closed.code, reason: c.closed.reason, clean: c.closed.clean });
        log(`slot ${slot} CLOSED code=${c.closed.code} reason=${JSON.stringify(c.closed.reason)} clean=${c.closed.clean}`);
      } catch (e) { log(`slot ${slot} attempt failed: ${e.message}`); if (lostAt === null) lostAt = now(); }
      conns.delete(c); c.close(1000, true);
      const d = Math.round(rnd(0, Math.min(30000, 500 * 2 ** k++))); log(`slot ${slot} backoff ${d} ms (full jitter, attempt ${k})`); await sleep(d);
    }
  }));
}

// ---------- child process for T6 ----------
async function child() {
  const cn = await new Conn(String(flags.room), { ka: 2 }).open(); await cn.join(String(flags.name ?? "kid")); // 2 s keepalive: denser than --keepalive, gives T6 fine lastSeen ages
  console.log("READY " + cn.id);
  process.stdin.on("end", () => process.exit(0)); process.stdin.resume();
  setTimeout(() => process.exit(0), 20 * 60_000);
}

// ---------- quota gate ----------
const ledgerFile = join(tmpdir(), "beam-do-budget-ledger.json");
const day = () => new Date().toISOString().slice(0, 10);
function ledger() { try { const l = JSON.parse(readFileSync(ledgerFile, "utf8")); if (l.date === day()) return l; } catch {} return { date: day(), doReq: 0, workerReq: 0, gbs: 0 }; }
function totals(items) {
  return items.reduce((t, { plan: p }) => ({ doReq: t.doReq + 2 * p.socks + p.msgs, workerReq: t.workerReq + p.socks + 2, gbs: t.gbs + p.gbs, seconds: t.seconds + p.seconds }), { doReq: 0, workerReq: 0, gbs: 0, seconds: 0 });
}
function gate(items) {
  const p = totals(items), l = ledger();
  if (p.seconds > MAX_SUITE_S) die(`projected ${Math.round(p.seconds)}s exceeds the hard suite limit ${MAX_SUITE_S}s`);
  say(`projection (pessimistic: 1 DO request per message, upgrade and close; ${WAKE_S}s billed per wake):`);
  let over = false, overTarget = false;
  for (const [n, run, prior, lim] of [["DO requests", p.doReq, l.doReq, LIMITS.doRequests], ["Worker requests", p.workerReq, l.workerReq, LIMITS.workerRequests], ["GB-s", p.gbs, l.gbs, LIMITS.gbs]]) {
    say(`  ${n.padEnd(16)} run ${run.toFixed(0).padStart(7)} (${((run / lim) * 100).toFixed(1)}% of limit)  earlier today ${prior.toFixed(0).padStart(7)}  total ${(((run + prior) / lim) * 100).toFixed(1)}% (cap ${CAP * 100}%)`);
    if (run + prior > lim * CAP) over = true; if (run > lim * SUITE_TARGET) overTarget = true;
  }
  say(`  wall clock about ${(p.seconds / 60).toFixed(1)} min${local ? "; local base: ledger not touched" : ""}`);
  if (overTarget) say(`  WARNING: this run alone is over ${SUITE_TARGET * 100}% of a daily limit`);
  if (flags["dry-run"]) process.exit(0);
  if (over && !local && !flags["allow-over-cap"]) die("projected use is past the cap; pass --allow-over-cap to override");
  if (!local) writeFileSync(ledgerFile, JSON.stringify({ date: l.date, doReq: l.doReq + p.doReq, workerReq: l.workerReq + p.workerReq, gbs: l.gbs + p.gbs }));
  return p;
}
function need() { if (!secret) die("SPIKE_SECRET is not set"); if (!/^https?:\/\//.test(base)) die("--base (or SPIKE_BASE) must be http(s)://host"); }
async function preflight() {
  const r = await fetch(`${base}/check?${new URLSearchParams({ k: secret })}`).catch((e) => die("cannot reach base: " + e.cause?.code));
  if (r.status !== 200) die(`/check returned ${r.status}; secret missing or wrong on the Worker`);
  const c = new Conn(room("pre")); await c.open();
  await c.info().catch(() => die("Worker has no {t:\"info\"} support: deploy the instrumented worker.ts first (and not while another run is in progress)"));
  c.close(1000, true);
}

// ---------- config and main ----------
const cfg = () => ({
  ka: KA, ka2: KA > 0 ? KA : 5, // T2 needs pings in its idle phase, so it never runs silent
  ladder: list("ladder", "2,5,8,9,10,11,12,15,20,30,60,120"), cycles: num("cycles", 5),
  pingSeconds: num("ping-seconds", 130), pinIntervals: list("pin-intervals", "5,8,9,10,11,12,15"), pinSeconds: num("pin-seconds", 120),
  silence: num("silence", 20), n4: num("n4", 12), n5: num("cap", 24), churnSeconds: num("churn-seconds", 15),
  stopSeconds: num("stop-seconds", 180), killSeconds: num("kill-seconds", 120), n8: num("n8", 5), cyc8: num("cyc8", 6),
  n9: num("cap", 24), events9: num("events9", 20), n11: num("cap", 24), rounds: num("rounds", 3),
});
const TESTS = { T1: t1, T2: t2, T3: t3, T4: t4, T5: t5, T6: t6, T7: t7, T8: t8, T9: t9, T11: t11 };
const SUITE = Object.keys(TESTS);

async function main() {
  if (cmd === "_child") return child();
  if (cmd === "watch") return watch();
  const names = cmd === "all" ? SUITE : String(cmd ?? "").toUpperCase().split(",");
  if (!names.length || names.some((n) => !TESTS[n])) die(`usage: stress.mjs <all|${SUITE.join("|")}|watch> [--base URL] [--dry-run] [--allow-over-cap] ...`);
  const c = cfg(); const items = names.map((n) => ({ id: n, t: TESTS[n], plan: TESTS[n].plan(c) }));
  const total = gate(items);
  need(); await preflight();
  const suiteTimer = setTimeout(() => (say("SUITE HARD TIME LIMIT, exiting"), closeScope(), process.exit(3)), (total.seconds * 1.6 + 120) * (1 + MAX_DROPS) * 1000);
  process.on("SIGINT", () => (closeScope(), process.exit(130)));
  const t0 = Date.now();
  for (const it of items) {
    say(`--- ${it.id} ${it.t.name} (plan ${Math.round(it.plan.seconds)}s) ---`);
    let to; const limit = (it.plan.seconds * 1.6 + 90) * (1 + MAX_DROPS); drops = 0; pending = [];
    try {
      // whole-test sample: a lost socket anywhere reruns the test; each attempt starts with an empty report buffer
      await Promise.race([sample(() => (pending = [], it.t.run(c))), new Promise((_, rej) => (to = setTimeout(() => rej(new Error(`test deadline ${Math.round(limit)}s`)), limit * 1000)))]);
    } catch (e) { pending = []; report(it.id, it.t.name, "FAIL", "error: " + e.message); } // one failing test never stops the next
    finally { clearTimeout(to); closeScope(); flush(); }
  }
  clearTimeout(suiteTimer);
  say("---- SUMMARY ----");
  say(JSON.stringify({ runId, host: base.replace(/^https?:\/\//, "").split("/")[0], wallS: Math.round((Date.now() - t0) / 1000), verdicts: Object.fromEntries(results.map((r) => [r.id, r.verdict])), drops: Object.fromEntries(results.map((r) => [r.id, r.drops])), actual: cnt,
    projected: { doReq: Math.round(total.doReq), workerReq: Math.round(total.workerReq), gbs: Math.round(total.gbs) } }));
  process.exit(results.some((r) => r.verdict === "FAIL") ? 1 : 0);
}
await main();
