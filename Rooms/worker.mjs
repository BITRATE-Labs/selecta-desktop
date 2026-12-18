// A room name is a one-way lookup derived on the desktop. Neither the
// human code nor the key used to authenticate the mix leaves the desktops.
// The leader opens one return socket for each guest lane. Do not multiplex
// music and timing data onto a shared TCP connection.
const reject = (status) => new Response(null, { status });
const digest = /^[0-9a-f]{64}$/;
const ticket = /^[0-9a-f]{32}$/;
const live = (ws) => ws.readyState === 1;
function close(ws) {
  try {
    if (ws && ws.readyState < 2) ws.close(1000);
  } catch {
    // The edge can observe the other end closing first.
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.search || url.protocol !== "https:")
      return reject(404);
    if (url.pathname === "/health")
      return Response.json(
        { service: "selecta-rooms", relay: 1 },
        {
          headers: { "cache-control": "no-store" },
        },
      );
    if (url.pathname !== "/v1") return reject(404);
    const h = request.headers;
    if (h.get("upgrade")?.toLowerCase() !== "websocket") return reject(426);
    if (h.has("origin")) return reject(403);
    const room = h.get("x-selecta-room");
    const role = h.get("x-selecta-role");
    const owner = h.get("x-selecta-owner");
    const lane = h.get("x-selecta-ticket");
    if (
      !digest.test(room) ||
      !["lead", "guest", "peer"].includes(role) ||
      (role === "guest" ? owner !== null : !digest.test(owner)) ||
      (role === "peer" ? !ticket.test(lane) : lane !== null)
    )
      return reject(400);
    // Anonymous connections. Allow multiple DJs behind the same router.
    const key = "selecta-rooms-open/" + request.headers.get("cf-connecting-ip");
    if (!(await env.OPENS.limit({ key })).success) return reject(429);
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
  },
};

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  find(tag) {
    return this.ctx.getWebSockets(tag).find(live);
  }

  cleanupAt(deadline) {
    // The ticket itself enforces expiry. This alarm only closes abandoned
    // sockets. Let existing DJs exchange clock messages while it is saved.
    return this.ctx.storage.setAlarm(deadline, {
      allowConcurrency: true,
      allowUnconfirmed: true,
    });
  }

  fetch(request) {
    const h = request.headers;
    const role = h.get("x-selecta-role");
    const owner = h.get("x-selecta-owner");
    const leader = this.find("lead");
    const { 0: client, 1: server } = new WebSocketPair();
    if (role === "lead") {
      if (leader && leader.deserializeAttachment().owner !== owner)
        return reject(409);
      close(leader);
      this.ctx.acceptWebSocket(server, ["lead"]);
      server.serializeAttachment({ owner });
      server.send("ready");
    } else if (role === "guest") {
      if (!leader) return reject(404);
      // Bound work on the leader if a participant repeatedly opens lanes.
      const waiting = this.ctx
        .getWebSockets("guest")
        .filter((ws) => live(ws) && !ws.deserializeAttachment().paired);
      if (waiting.length >= 32) return reject(429);
      const id = crypto.randomUUID().replaceAll("-", "");
      const deadline = Date.now() + 10000;
      this.ctx.acceptWebSocket(server, ["g" + id, "guest"]);
      server.serializeAttachment({
        to: "p" + id,
        paired: false,
        deadline,
      });
      leader.send(id);
      // Existing unanswered dials already have an earlier cleanup scheduled.
      if (!waiting.length) this.ctx.waitUntil(this.cleanupAt(deadline));
    } else {
      if (!leader || leader.deserializeAttachment().owner !== owner)
        return reject(403);
      const id = h.get("x-selecta-ticket");
      const guest = this.find("g" + id);
      const pending = guest?.deserializeAttachment();
      if (!pending || pending.paired || pending.deadline <= Date.now())
        return reject(410);
      this.ctx.acceptWebSocket(server, ["p" + id]);
      server.serializeAttachment({ to: "g" + id, paired: true, first: 32 });
      guest.serializeAttachment({ to: "p" + id, paired: true, first: 72 });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  alarm() {
    let next = Infinity;
    for (const ws of this.ctx.getWebSockets("guest").filter(live)) {
      const state = ws.deserializeAttachment();
      if (state.paired) continue;
      if (state.deadline <= Date.now()) close(ws);
      else next = Math.min(next, state.deadline);
    }
    if (next < Infinity) return this.cleanupAt(next);
  }

  webSocketMessage(ws, data) {
    const state = ws.deserializeAttachment();
    const other = state.paired && this.find(state.to);
    if (
      !other ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength > 2097152 ||
      (state.first ? data.byteLength !== state.first : data.byteLength < 40)
    ) {
      close(other);
      close(ws);
      return;
    }
    if (state.first) ws.serializeAttachment({ to: state.to, paired: true });
    try {
      other.send(data);
    } catch {
      close(other);
      close(ws);
    }
  }

  webSocketClose(ws) {
    const state = ws.deserializeAttachment();
    if (state.paired) close(this.find(state.to));
    close(ws);
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
