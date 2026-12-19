// SPIKE-DO throwaway. One hibernating SQLite-backed DO, zero storage rows, no timers, no outbound I/O,
// no waitUntil, no DO RPC, no namespace use inside the object. Presence lives in socket attachments.
import { DurableObject } from "cloudflare:workers";

declare const WebSocketPair: any;
declare const WebSocketRequestResponsePair: any;

interface Env {
  RENDEZVOUS: any;
  SPIKE_SECRET?: string;
}
interface Att {
  id: string;
  name: string;
  joined: boolean;
}

// Constant-time: compare SHA-256 digests (equal length) with timingSafeEqual.
async function secretOk(provided: string | null, secret: string | undefined): Promise<boolean> {
  if (!secret) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided ?? "")),
    crypto.subtle.digest("SHA-256", enc.encode(secret)),
  ]);
  return (crypto.subtle as any).timingSafeEqual(a, b);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    // Refuse before any Durable Object is addressed.
    if (!env.SPIKE_SECRET) return new Response("spike secret not configured", { status: 503 });
    if (!(await secretOk(url.searchParams.get("k"), env.SPIKE_SECRET))) {
      return new Response("forbidden", { status: 403 });
    }
    if (url.pathname === "/check") return Response.json({ ok: true });
    if (url.pathname === "/ip") {
      // Presence only, never the value.
      const h = req.headers;
      return Response.json({
        cfConnectingIp: h.has("cf-connecting-ip"),
        xForwardedFor: h.has("x-forwarded-for"),
        xRealIp: h.has("x-real-ip"),
      });
    }
    if (url.pathname === "/ws") {
      if (req.headers.get("upgrade") !== "websocket") return new Response("upgrade required", { status: 426 });
      const room = url.searchParams.get("room") ?? "";
      if (!/^[a-z0-9-]{1,40}$/.test(room)) return new Response("bad room", { status: 400 });
      return env.RENDEZVOUS.getByName(room).fetch(req);
    }
    return new Response("not found", { status: 404 });
  },
};

export class RendezvousDO extends DurableObject<Env> {
  // STRESS instrumentation: in memory only, so a fresh instanceId after a quiet spell proves the object was
  // evicted and rebuilt. `wakes` counts JS events on this instance (upgrade, message, close, error).
  private readonly instanceId = crypto.randomUUID().slice(0, 8);
  private readonly bootMs = Date.now();
  private wakes = 0;
  private errors = 0;

  constructor(ctx: any, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(_req: Request): Promise<Response> {
    this.wakes++;
    const { 0: client, 1: server } = Object.values(new WebSocketPair()) as any[];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: crypto.randomUUID(), name: "", joined: false } satisfies Att);
    return new Response(null, { status: 101, webSocket: client } as any);
  }

  webSocketMessage(ws: any, message: string | ArrayBuffer): void {
    this.wakes++;
    if (typeof message !== "string") return;
    if (message.length > 1_000_000) {
      // Oversize probe: report the length without parsing (keeps the isolate small).
      ws.send(JSON.stringify({ t: "big", len: message.length }));
      return;
    }
    let m: any;
    try {
      m = JSON.parse(message);
    } catch {
      return;
    }
    const att = ws.deserializeAttachment() as any;
    const reply = (o: object) => ws.send(JSON.stringify({ i: this.instanceId, ...o }));
    if (m.t === "join") {
      ws.serializeAttachment({ ...att, name: String(m.name ?? "").slice(0, 32), joined: true });
      this.pushRoster();
    } else if (m.t === "leave") {
      ws.serializeAttachment({ ...att, joined: false });
      this.pushRoster();
    } else if (m.t === "tick") {
      reply({ t: "ack" });
    } else if (m.t === "info") {
      reply({
        t: "info",
        boot: this.bootMs,
        wakes: this.wakes,
        errors: this.errors,
        sockets: this.ctx.getWebSockets().length,
        att: { ...att, pad: undefined, padLen: att?.pad?.length ?? 0 },
        lastSeen: this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null,
        now: Date.now(),
      });
    } else if (m.t === "who") {
      reply({ t: "who", now: Date.now(), members: this.members().members });
    } else if (m.t === "echo") {
      const d = typeof m.d === "string" ? m.d : null;
      reply({ t: "echo", len: d?.length ?? -1, d: d !== null && d.length <= 1_048_576 ? d : undefined });
    } else if (m.t === "att") {
      try {
        ws.serializeAttachment({ ...att, pad: "x".repeat(Math.max(0, Number(m.n) | 0)) });
        reply({ t: "att", ok: true, n: m.n });
      } catch (e: any) {
        reply({ t: "att", ok: false, n: m.n, err: String(e?.message ?? e).slice(0, 200) });
      }
    } else if (m.t === "close") {
      try {
        ws.close(Number(m.code), String(m.reason ?? ""));
      } catch (e: any) {
        reply({ t: "close", ok: false, err: String(e?.message ?? e).slice(0, 200) });
      }
    }
  }

  webSocketClose(ws: any, code: number): void {
    this.wakes++;
    const gone = (ws.deserializeAttachment() as Att | null)?.id;
    try {
      ws.close(code >= 1000 && code <= 4999 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1000);
    } catch {
      /* already closed */
    }
    this.pushRoster(gone);
  }

  webSocketError(ws: any): void {
    this.wakes++;
    this.errors++;
    this.pushRoster((ws?.deserializeAttachment?.() as Att | null)?.id);
  }

  private members(excludeId?: string) {
    const members: { id: string; name: string; lastSeen: number | null }[] = [];
    const joined: any[] = [];
    for (const s of this.ctx.getWebSockets()) {
      const a = s.deserializeAttachment() as Att | null;
      if (!a?.joined || a.id === excludeId) continue;
      joined.push(s);
      members.push({ id: a.id, name: a.name, lastSeen: this.ctx.getWebSocketAutoResponseTimestamp(s)?.getTime() ?? null });
    }
    return { members, joined };
  }

  // Roster is rebuilt from attachments on every push; nothing is stored.
  private pushRoster(excludeId?: string): void {
    const { members, joined } = this.members(excludeId);
    const out = JSON.stringify({ t: "roster", i: this.instanceId, members });
    for (const s of joined) {
      try {
        s.send(out);
      } catch {
        /* closing */
      }
    }
  }
}
