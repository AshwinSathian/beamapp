// SPIKE-ICE throwaway. Serves the page and relays WebRTC signalling between two sockets in a room.
// The relay never parses, logs or stores a message (SDP and candidates contain IP addresses). No storage rows,
// no timers, no outbound I/O. Room state is the live socket attachments only.
import { DurableObject } from "cloudflare:workers";
// @ts-expect-error imported as text through the [[rules]] block in wrangler.toml
import page from "../dc-throughput.html";

declare const WebSocketPair: any;
declare const WebSocketRequestResponsePair: any;

interface Env {
  ROOM: any;
  SPIKE_SECRET?: string;
}
const MAX_MSG_BYTES = 32768; // an SDP with candidates is a few KB
const MAX_MSGS_PER_SOCKET = 5000; // 20 attempts use well under 1,500 (auto-responded pings do not count)
const MAX_SOCKETS = 2;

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
    if (!(await secretOk(url.searchParams.get("k"), env.SPIKE_SECRET))) return new Response("forbidden", { status: 403 });
    if (url.pathname === "/") {
      return new Response(page as string, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" },
      });
    }
    if (url.pathname === "/ws") {
      if (req.headers.get("upgrade") !== "websocket") return new Response("upgrade required", { status: 426 });
      const room = url.searchParams.get("room") ?? "";
      if (!/^[a-z0-9]{4,24}$/.test(room)) return new Response("bad room", { status: 400 });
      return env.ROOM.getByName(room).fetch(req);
    }
    return new Response("not found", { status: 404 });
  },
};

interface Att {
  role: "a" | "b";
  n: number;
  old?: boolean; // replaced by a reconnect: its close must not tell the peer it left
}

export class IceRoomDO extends DurableObject<Env> {
  constructor(ctx: any, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object; the client pings every 10 s.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request): Promise<Response> {
    const want = new URL(req.url).searchParams.get("role");
    let socks: any[] = this.ctx.getWebSockets();
    // A reconnecting client reclaims its role; the old socket of that role is dead from the client's view.
    if (want === "a" || want === "b") {
      for (const s of socks) {
        const a = s.deserializeAttachment() as Att;
        if (a?.role === want) { s.serializeAttachment({ ...a, old: true }); s.close(1000, "replaced"); }
      }
      socks = socks.filter((s) => (s.deserializeAttachment() as Att)?.role !== want);
    }
    if (socks.length >= MAX_SOCKETS) return new Response("room full", { status: 409 });
    const taken = new Set(socks.map((s) => (s.deserializeAttachment() as Att)?.role));
    const role: "a" | "b" = want && !taken.has(want as any) ? (want as "a" | "b") : taken.has("a") ? "b" : "a";
    const { 0: client, 1: server } = Object.values(new WebSocketPair()) as any[];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role, n: 0 } satisfies Att);
    server.send(JSON.stringify({ t: "role", role, peer: socks.length > 0 }));
    for (const s of socks) s.send(JSON.stringify({ t: "peer", present: true }));
    return new Response(null, { status: 101, webSocket: client } as any);
  }

  webSocketMessage(ws: any, message: string | ArrayBuffer): void {
    if (typeof message !== "string" || message.length > MAX_MSG_BYTES) return void ws.close(1009, "bad message");
    const att = ws.deserializeAttachment() as Att;
    if (++att.n > MAX_MSGS_PER_SOCKET) return void ws.close(1008, "too many messages");
    ws.serializeAttachment(att);
    for (const s of this.ctx.getWebSockets()) if (s !== ws) s.send(message);
  }

  webSocketClose(ws: any, code: number): void {
    try {
      ws.close(code >= 1000 && code <= 4999 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1000);
    } catch {
      /* already closed */
    }
    this.gone(ws);
  }

  webSocketError(ws: any): void {
    this.gone(ws);
  }

  private gone(ws: any): void {
    if ((ws.deserializeAttachment() as Att)?.old) return;
    for (const s of this.ctx.getWebSockets()) {
      if (s === ws) continue;
      try {
        s.send(JSON.stringify({ t: "peer", present: false }));
      } catch {
        /* closing */
      }
    }
  }
}
