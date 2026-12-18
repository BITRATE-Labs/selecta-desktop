// A room name is a one-way lookup derived on the desktop. Neither the
// human code nor the key used to authenticate the mix leaves the desktops.
// The leader opens one return socket for each guest lane. Do not multiplex
// music and timing data onto a shared TCP connection.
// A public room publishes its listener key in the directory. The relay can
// then read the listener lanes of that room, never the lanes of DJs.
const reject = (status) => new Response(null, { status });
// A page cannot read the HTTP status of a refused WebSocket, only the close
// code of an accepted one. Browser lanes are refused this way instead:
// 4400 invalid, 4404 no such room, 4426 the page is too old for this relay,
// 4429 room full or too many connections. Desktop lanes keep HTTP statuses.
const BROWSER = 1;
function refuse(code) {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(code, "");
  return new Response(null, { status: 101, webSocket: client });
}
const CLOSE = { 400: 4400, 404: 4404, 426: 4426, 429: 4429, 503: 4429 };
const refusal = (browser) => (status) =>
  browser ? refuse(CLOSE[status]) : reject(status);
const digest = /^[0-9a-f]{64}$/;
const ticket = /^[0-9a-f]{32}$/;
const live = (ws) => ws.readyState === 1;
// Paired guest lanes per room. Each person uses two. See docs/Rooms.md.
const LANES = 40;
const WAITING = 32;
const IDLE = 30 * 60000;
// Listings expire unless the leader repeats them. The desktop sends one
// every 10 seconds.
const EXPIRY = 30000;
const LISTED = 100;
const ALERT = "basic@basicbit.net";
const SENDER = "selecta-rooms@basicbit.net";
function close(ws, code = 1000) {
  try {
    if (ws && ws.readyState < 2) ws.close(code);
  } catch {
    // The edge can observe the other end closing first.
  }
}
const json = (body, headers = {}) =>
  new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    },
  });
const directory = (env) => env.DIRECTORY.get(env.DIRECTORY.idFromName("v1"));
const call = async (env, path, body) => {
  const r = await directory(env).fetch("https://directory/" + path, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
  return r.json();
};
function origins(env) {
  return (
    env.ORIGINS ??
    "https://selecta.basicbit.net,http://localhost:5173,http://127.0.0.1:5173"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
async function hash(text) {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(d)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const h = request.headers;
    const origin = h.get("origin");
    // Browsers may only use the room lanes and the directory, and only
    // from the configured pages. Desktop requests carry no origin.
    if (origin !== null && !origins(env).includes(origin)) return reject(403);
    const cors = origin
      ? { "access-control-allow-origin": origin, vary: "origin" }
      : {};
    // Plain HTTP is only for a local `wrangler dev --var LOCAL_HTTP:1` relay.
    if (url.protocol !== "https:" && env.LOCAL_HTTP !== "1") return reject(404);
    if (url.pathname === "/v1/admin" && request.method === "POST")
      return admin(request, env);
    const browser =
      origin !== null &&
      url.pathname === "/v1" &&
      h.get("upgrade")?.toLowerCase() === "websocket";
    const no = refusal(browser);
    const query = [...url.searchParams.keys()];
    const known = browser ? ["room", "v"] : ["room"];
    if (
      request.method !== "GET" ||
      query.some((k) => !known.includes(k)) ||
      new Set(query).size !== query.length
    )
      return no(browser ? 400 : 404);
    if (url.pathname === "/health" && !url.search)
      return json({ service: "selecta-rooms", relay: 2 }, cors);
    const key = "selecta-rooms-open/" + h.get("cf-connecting-ip");
    if (url.pathname === "/v1/rooms" && !url.search) {
      if (!(await env.OPENS.limit({ key })).success) return reject(429);
      const list = await directory(env).fetch("https://directory/list");
      const body = await list.text();
      if (h.get("upgrade")?.toLowerCase() !== "websocket")
        return new Response(body, {
          status: list.status,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            ...cors,
          },
        });
      // The desktop reads the list on the same TLS path as its rooms.
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.send(body);
      server.close(1000);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname !== "/v1") return reject(404);
    if (h.get("upgrade")?.toLowerCase() !== "websocket") return reject(426);
    // A browser cannot send custom headers on a WebSocket. It may dial a
    // guest lane by putting the room in the query instead, with the lane
    // format it speaks.
    if (browser && !(Number(url.searchParams.get("v")) >= BROWSER))
      return no(426);
    const queried = url.searchParams.get("room");
    const room = queried ?? h.get("x-selecta-room");
    const role = queried !== null ? "guest" : h.get("x-selecta-role");
    const owner = h.get("x-selecta-owner");
    const lane = h.get("x-selecta-ticket");
    if (
      !digest.test(room) ||
      !["lead", "guest", "peer"].includes(role) ||
      (queried !== null &&
        (h.has("x-selecta-role") || h.has("x-selecta-room"))) ||
      (role === "guest" ? owner !== null : !digest.test(owner)) ||
      (role === "peer" ? !ticket.test(lane) : lane !== null) ||
      (origin !== null && role !== "guest")
    )
      return no(400);
    // Anonymous connections. Allow multiple DJs behind the same router.
    if (!(await env.OPENS.limit({ key })).success) return no(429);
    if (role === "lead" && !(await env.LEADS.limit({ key })).success)
      return reject(429);
    const headers = new Headers(h);
    headers.set("x-selecta-room", room);
    headers.set("x-selecta-role", role);
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request.url, {
      headers,
    });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(watch(env));
  },
};

async function admin(request, env) {
  const token = request.headers.get("authorization") ?? "";
  if (
    !env.ADMIN_TOKEN ||
    (await hash(token)) !== (await hash("Bearer " + env.ADMIN_TOKEN))
  )
    return reject(404);
  let body;
  try {
    body = await request.json();
  } catch {
    return reject(400);
  }
  // Proves the email path after setup. Sends one message per request.
  if (body.alert === "test") {
    await env.ALERTS.send({
      to: ALERT,
      from: SENDER,
      subject: "Selecta rooms: test alert",
      text: "The relay alarm can reach you.",
    });
    return json({ ok: true });
  }
  return json(await call(env, "admin", body));
}

// Exercise the real pairing and forwarding code inside a room object.
// This does not cover DNS or TLS at the edge. See docs/BUILD.md.
const size = (m) => m?.byteLength ?? m?.size;
async function probe(env, timeout = 5000) {
  const stub = env.ROOMS.get(env.ROOMS.idFromName("f".repeat(64)));
  const owner = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const sockets = [];
  const open = async (role, extra = {}) => {
    const r = await stub.fetch("https://probe/v1", {
      headers: {
        upgrade: "websocket",
        "x-selecta-room": "f".repeat(64),
        "x-selecta-role": role,
        ...extra,
      },
    });
    if (r.status !== 101) throw Error(role + " lane returned " + r.status);
    const ws = r.webSocket;
    ws.accept();
    sockets.push(ws);
    const inbox = [];
    let wake = null;
    ws.addEventListener("message", (e) => {
      inbox.push(e.data);
      wake?.();
    });
    ws.next = () =>
      inbox.length
        ? Promise.resolve(inbox.shift())
        : new Promise((res, rej) => {
            const t = setTimeout(
              () => rej(Error(role + " lane timed out")),
              timeout,
            );
            wake = () => {
              clearTimeout(t);
              wake = null;
              res(inbox.shift());
            };
          });
    return ws;
  };
  try {
    const lead = await open("lead", { "x-selecta-owner": owner });
    if ((await lead.next()) !== "ready") throw Error("Leader not ready");
    const guest = await open("guest");
    const id = await lead.next();
    const peer = await open("peer", {
      "x-selecta-owner": owner,
      "x-selecta-ticket": id,
    });
    peer.send(new Uint8Array(32));
    // A socket returned by fetch() receives binary frames as a Blob.
    if (size(await guest.next()) !== 32) throw Error("Challenge lost");
    guest.send(new Uint8Array(72));
    if (size(await peer.next()) !== 72) throw Error("Reply lost");
  } finally {
    sockets.forEach((ws) => close(ws));
  }
}

// One email when the relay starts failing, a reminder every six hours while
// it stays down and one when it recovers.
async function watch(env, check = probe) {
  let problem = "";
  try {
    await check(env);
    const listed = await (
      await directory(env).fetch("https://directory/list")
    ).json();
    if (listed.rooms.length >= LISTED)
      problem = "The public room directory is full. Check for abuse.";
  } catch (e) {
    problem = "Relay check failed: " + (e?.message ?? e);
  }
  const verdict = await call(env, "watch", { problem });
  if (verdict.send)
    await env.ALERTS.send({
      to: ALERT,
      from: SENDER,
      subject: verdict.subject,
      text: verdict.text,
    });
  return verdict;
}

const text = /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u;
const clean = (s, max, min) =>
  typeof s === "string" &&
  s === s.trim() &&
  [...s].length <= max &&
  [...s].length >= min &&
  text.test(s);
function listing(v) {
  if (
    !v ||
    !clean(v.name, 40, 1) ||
    !clean(v.dj, 28, 0) ||
    !Number.isInteger(v.listeners) ||
    v.listeners < 0 ||
    v.listeners > 999 ||
    typeof v.app !== "string" ||
    !/^\d{1,4}\.\d{1,4}\.\d{1,4}([-+][0-9A-Za-z.-]{1,24})?$/.test(v.app) ||
    typeof v.network !== "string" ||
    !/^\d{1,4}\.\d{1,4}-\d{1,4}$/.test(v.network) ||
    !digest.test(v.key) ||
    typeof v.requests !== "boolean"
  )
    return null;
  const { name, dj, listeners, app, network, key, requests } = v;
  return { name, dj, listeners, app, network, key, requests };
}

// The runtime accepts only handlers as module exports. Tests reach the
// limits and the alarm through these.
export class Room {
  static limits = { LANES, LISTED, EXPIRY };
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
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
      server.serializeAttachment({
        owner,
        room: h.get("x-selecta-room"),
        ip: h.get("cf-connecting-ip"),
        quiet: Date.now(),
      });
      server.send("ready");
      if (!this.waiting().length)
        this.ctx.waitUntil(this.cleanupAt(Date.now() + IDLE));
    } else if (role === "guest") {
      // The edge only lets allowed pages through with an origin.
      const no = refusal(h.has("origin"));
      if (!leader) return no(404);
      // Bound work on the leader if a participant repeatedly opens lanes.
      const waiting = this.waiting();
      if (waiting.length >= WAITING) return no(429);
      if (
        this.ctx.getWebSockets("guest").filter(live).length - waiting.length >=
        LANES
      )
        return no(503);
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

  waiting() {
    return this.ctx
      .getWebSockets("guest")
      .filter((ws) => live(ws) && !ws.deserializeAttachment().paired);
  }

  alarm() {
    const now = Date.now();
    let next = Infinity;
    const guests = this.ctx.getWebSockets("guest").filter(live);
    for (const ws of guests) {
      const state = ws.deserializeAttachment();
      if (state.paired) continue;
      if (state.deadline <= now) close(ws);
      else next = Math.min(next, state.deadline);
    }
    // A leader whose room has had no lanes for half an hour is abandoned.
    const lead = this.find("lead");
    if (lead) {
      const state = lead.deserializeAttachment();
      if (guests.some(live)) {
        state.quiet = now;
        lead.serializeAttachment(state);
      }
      if (state.quiet + IDLE <= now) this.closeLead(lead, 4000);
      else next = Math.min(next, state.quiet + IDLE);
    }
    if (next < Infinity) return this.cleanupAt(next);
  }

  closeLead(ws, code) {
    const { room } = ws.deserializeAttachment();
    close(ws, code);
    if (this.env?.DIRECTORY)
      this.ctx.waitUntil(call(this.env, "drop", { room }));
  }

  async lead(ws, data) {
    const state = ws.deserializeAttachment();
    if (data === "unlist") {
      await call(this.env, "drop", { room: state.room });
      return ws.send("unlisted");
    }
    let entry = null;
    try {
      entry = listing(JSON.parse(data.slice("announce ".length)));
    } catch {
      // Treated as invalid below.
    }
    if (!data.startsWith("announce ") || !entry)
      return ws.send("refused Invalid listing");
    if (
      !(await this.env.LISTS.limit({ key: "selecta-rooms-list/" + state.ip }))
        .success
    )
      return ws.send("refused Too many listings. Try again shortly");
    const r = await call(this.env, "put", { room: state.room, entry });
    ws.send(r.ok ? "listed" : "refused " + r.reason);
  }

  webSocketMessage(ws, data) {
    const state = ws.deserializeAttachment();
    if (state.owner && typeof data === "string" && data.length <= 2048)
      return this.lead(ws, data);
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
    if (state.owner) return this.closeLead(ws);
    if (state.paired) close(this.find(state.to));
    close(ws);
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}

// One object holds the public listings. They live in memory: after an
// eviction the next heartbeats restore them within 10 seconds. Operator
// blocks and the alert state persist.
export class Directory {
  static watch = watch;
  constructor(ctx) {
    this.ctx = ctx;
    this.rooms = new Map();
  }

  async fetch(request) {
    const path = new URL(request.url).pathname.slice(1);
    const body = path === "list" ? null : await request.json();
    const store = this.ctx.storage;
    const now = Date.now();
    for (const [room, e] of this.rooms)
      if (e.expires <= now) this.rooms.delete(room);
    if (path === "list") {
      const off = await store.get("off");
      const rooms = off
        ? []
        : [...this.rooms.values()]
            .sort((a, b) => b.listeners - a.listeners || a.started - b.started)
            .map(({ expires: _, ...e }) => e);
      return json({ rooms });
    }
    if (path === "put") {
      const { room, entry } = body;
      const known = this.rooms.get(room);
      let reason = "";
      if (await store.get("off")) reason = "The public room list is paused";
      else if (await store.get("block/" + room))
        reason = "This room cannot be listed";
      else if (!known && this.rooms.size >= LISTED)
        reason = "The public room list is full";
      if (reason) {
        this.rooms.delete(room);
        return json({ ok: false, reason });
      }
      this.rooms.set(room, {
        room,
        ...entry,
        started: known?.started ?? now,
        expires: now + EXPIRY,
      });
      return json({ ok: true });
    }
    if (path === "drop") {
      this.rooms.delete(body.room);
      return json({ ok: true });
    }
    if (path === "admin") {
      if (typeof body.directory === "boolean")
        await store.put("off", !body.directory);
      if (digest.test(body.delist)) {
        await store.put("block/" + body.delist, true);
        this.rooms.delete(body.delist);
      }
      if (digest.test(body.allow)) await store.delete("block/" + body.allow);
      return json({
        ok: true,
        directory: !(await store.get("off")),
        listed: this.rooms.size,
      });
    }
    if (path === "watch") {
      const last = (await store.get("alert")) ?? { problem: "", sent: 0 };
      const repeat = last.problem && now - last.sent >= 6 * 3600000;
      let send = false;
      let subject = "";
      if (body.problem && (!last.problem || repeat)) {
        send = true;
        subject = "Selecta rooms: " + (repeat ? "still failing" : "failing");
      } else if (!body.problem && last.problem) {
        send = true;
        subject = "Selecta rooms: recovered";
      }
      if (send || body.problem !== last.problem)
        await store.put("alert", {
          problem: body.problem,
          sent: send ? now : last.sent,
        });
      return json({
        send,
        subject,
        text:
          (body.problem || "The relay check passed again.") +
          "\n\nSee docs/BUILD.md in the Selecta repository.",
      });
    }
    return reject(404);
  }
}
