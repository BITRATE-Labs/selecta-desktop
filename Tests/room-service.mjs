import assert from "node:assert/strict";
import test from "node:test";
import relay, { Room, Directory } from "../Rooms/worker.mjs";
const { LANES, LISTED, EXPIRY } = Room.limits;

// The Worker runtime supplies these globals. Model open/closed and attachment
// state separately from object instances to exercise hibernation and restart.
class Socket {
  readyState = 1;
  sent = [];
  close(code) {
    this.readyState = 3;
    this.code = code;
  }
  accept() {}
  send(data) {
    this.sent.push(data);
  }
  serializeAttachment(value) {
    this.state = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.state);
  }
}
globalThis.WebSocketPair = class {
  0 = new Socket();
  1 = new Socket();
  constructor() {
    // Closing the accepted end delivers its code to the page's end.
    const close = this[1].close.bind(this[1]);
    this[1].close = (code) => {
      close(code);
      this[0].close(code);
    };
  }
};
globalThis.WebSocketRequestResponsePair = class {};
const Real = globalThis.Response;
globalThis.Response = class extends Real {
  constructor(body, options = {}) {
    if (options.status !== 101) return new Real(body, options);
    super(null);
    Object.defineProperty(this, "status", { value: 101 });
    this.webSocket = options.webSocket;
  }
};
let now = 1e12;
// Everything the rooms asked the runtime to keep running for.
const background = [];
const settle = () => Promise.all(background.splice(0));
Date.now = () => now;

function storage() {
  const map = new Map();
  return {
    map,
    async get(k) {
      return map.get(k);
    },
    async put(k, v) {
      map.set(k, structuredClone(v));
    },
    async delete(k) {
      map.delete(k);
    },
  };
}

function service() {
  const names = new Map();
  const sockets = [];
  const alarms = [];
  const allowed = { OPENS: true, LEADS: true, LISTS: true };
  const limiter = (name) => ({
    limit: async () => ({ success: allowed[name] }),
  });
  const dir = new Directory({ storage: storage() });
  const env = {
    ADMIN_TOKEN: "secret",
    OPENS: limiter("OPENS"),
    LEADS: limiter("LEADS"),
    LISTS: limiter("LISTS"),
    DIRECTORY: {
      idFromName: (n) => n,
      get: () => ({ fetch: (url, init) => dir.fetch(new Request(url, init)) }),
    },
    ROOMS: {
      idFromName: (n) => n,
      get(name) {
        if (!names.has(name)) {
          const tagged = [];
          names.set(name, {
            acceptWebSocket(ws, tags) {
              sockets.push(ws);
              tagged.push({ ws, tags });
            },
            getWebSockets(tag) {
              return tagged
                .filter((x) => x.tags.includes(tag))
                .map((x) => x.ws);
            },
            setWebSocketAutoResponse() {},
            waitUntil(work) {
              background.push(work);
            },
            storage: {
              async setAlarm(at, options) {
                alarms.push({ at, options });
              },
            },
          });
        }
        const room = new Room(names.get(name), env);
        const inner = Room.prototype.fetch.bind(room);
        room.fetch = (url, init) =>
          inner(typeof url === "string" ? { url, ...init } : url);
        return room;
      },
    },
  };
  const id = "1".repeat(64);
  async function request(path, headers = {}, method = "GET", body) {
    return relay.fetch(
      new Request("https://example.org" + path, {
        method,
        headers: { "cf-connecting-ip": "1.2.3.4", ...headers },
        body,
      }),
      env,
    );
  }
  async function open(
    role,
    lane,
    owner = "2".repeat(64),
    room = id,
    extra = {},
  ) {
    const headers = {
      upgrade: "websocket",
      "x-selecta-role": role,
      "x-selecta-room": room,
      ...extra,
    };
    if (role !== "guest") headers["x-selecta-owner"] = owner;
    if (lane) headers["x-selecta-ticket"] = lane;
    const result = await request("/v1", headers);
    return result.status === 101 ? sockets.at(-1) : result.status;
  }
  const list = async (headers) =>
    (await (await request("/v1/rooms", headers)).json()).rooms;
  const admin = (body, token = "secret") =>
    request(
      "/v1/admin",
      { authorization: "Bearer " + token },
      "POST",
      JSON.stringify(body),
    );
  return {
    open,
    request,
    list,
    admin,
    alarms,
    env,
    allowed,
    room: (name = id) => env.ROOMS.get(name),
  };
}

const entry = (over = {}) => ({
  name: "Friday warmup",
  dj: "BASIC",
  listeners: 2,
  app: "0.7.0",
  network: "2.9-9",
  key: "a".repeat(64),
  requests: true,
  ...over,
});
const announce = (s, lead, over, room) =>
  s
    .room(room)
    .webSocketMessage(lead, "announce " + JSON.stringify(entry(over)));

test("guest cleanup never gates the live clock or postpones an earlier deadline", async () => {
  const s = service();
  await s.open("lead");
  const first = await s.open("guest");
  const next = await s.open("guest");
  const options = { allowConcurrency: true, allowUnconfirmed: true };
  assert.deepEqual(s.alarms.slice(1), [{ at: first.state.deadline, options }]);
  first.state.deadline = 0;
  await s.room().alarm();
  assert.equal(first.readyState, 3);
  assert.equal(next.readyState, 1);
  assert.equal(s.alarms[2].at, next.state.deadline);
  next.state.deadline = 0;
  await s.room().alarm();
  assert.equal(next.readyState, 3);
  // Only the abandoned-room check remains.
  assert.equal(s.alarms.at(-1).at, now + 30 * 60000);
});

test("unknown codes, invalid headers, duplicate leaders and wrong return tickets fail closed", async () => {
  const s = service();
  assert.equal(await s.open("guest"), 404);
  assert.equal(await s.open("lead", undefined, "bad"), 400);
  const owner = await s.open("lead");
  assert.deepEqual(owner.sent, ["ready"]);
  assert.equal(await s.open("lead", undefined, "3".repeat(64)), 409);
  assert.equal(
    await s.open("guest", undefined, undefined, "4".repeat(64)),
    404,
  );
  const a = await s.open("guest");
  const ticket = owner.sent.at(-1);
  assert.equal(await s.open("peer", ticket, "4".repeat(64)), 403);
  assert.equal(await s.open("peer", "0".repeat(32)), 410);
  const b = await s.open("peer", ticket);
  assert.equal(await s.open("peer", ticket), 410);
  assert.equal(b.readyState, 1);
  s.room().webSocketClose(a);
  assert.equal(b.readyState, 3);
  s.allowed.OPENS = false;
  assert.equal(await s.open("guest"), 429);
});
test("independent encrypted lanes survive control reconnect, handle bad frames, and never cross", async () => {
  const s = service();
  const owner = await s.open("lead");
  const a = await s.open("guest");
  const b = await s.open("guest");
  const y = await s.open("peer", owner.sent[2]);
  const x = await s.open("peer", owner.sent[1]);
  await s.open("lead");
  assert.equal(owner.readyState, 3);
  const nonce = new ArrayBuffer(32);
  const reply = new ArrayBuffer(72);
  const packet = new ArrayBuffer(96100);
  s.room().webSocketMessage(y, nonce);
  s.room().webSocketMessage(b, reply);
  s.room().webSocketMessage(b, packet);
  assert.deepEqual(a.sent, []);
  assert.deepEqual(b.sent, [nonce]);
  assert.deepEqual(x.sent, []);
  assert.deepEqual(y.sent, [reply, packet]);
  s.room().webSocketMessage(y, new ArrayBuffer(2097153));
  assert.equal(y.readyState, 3);
  assert.equal(b.readyState, 3);
  assert.equal(a.readyState, 1);
  s.room().webSocketMessage(x, "invalid");
  assert.equal(a.readyState, 3);
});
test("expire unanswered dials, reject traffic before pairing and close malformed challenges", async () => {
  const s = service();
  const owner = await s.open("lead");
  const a = await s.open("guest");
  a.state.deadline = 0;
  s.room().alarm();
  assert.equal(a.readyState, 3);
  assert.equal(await s.open("peer", owner.sent.at(-1)), 410);
  const b = await s.open("guest");
  s.room().webSocketMessage(b, new ArrayBuffer(72));
  assert.equal(b.readyState, 3);
  const c = await s.open("guest");
  const p = await s.open("peer", owner.sent.at(-1));
  s.room().webSocketMessage(p, new ArrayBuffer(31));
  assert.equal(c.readyState, 3);
});

test("a listing appears, refreshes, expires without heartbeats and leaves with its leader", async () => {
  const s = service();
  const lead = await s.open("lead");
  await announce(s, lead);
  assert.equal(lead.sent.at(-1), "listed");
  const [first] = await s.list();
  assert.deepEqual(first, { room: "1".repeat(64), ...entry(), started: now });
  now += EXPIRY - 1000;
  await announce(s, lead, { listeners: 5 });
  now += EXPIRY - 1000;
  const [later] = await s.list();
  assert.equal(later.listeners, 5);
  assert.equal(later.started, first.started);
  now += 2000;
  assert.deepEqual(await s.list(), []);
  await announce(s, lead);
  await s.room().webSocketMessage(lead, "unlist");
  assert.equal(lead.sent.at(-1), "unlisted");
  assert.deepEqual(await s.list(), []);
  await announce(s, lead);
  s.room().webSocketClose(lead);
  await settle();
  assert.deepEqual(await s.list(), []);
  // The desktop also reads the list over a WebSocket.
  const ws = await s.request("/v1/rooms", { upgrade: "websocket" });
  assert.equal(ws.status, 101);
});

test("listings are validated and rate limited, and a guest cannot announce", async () => {
  const s = service();
  const lead = await s.open("lead");
  for (const bad of [
    { name: "" },
    { name: " padded" },
    { name: "x".repeat(41) },
    { name: "bidi\u202e" },
    { dj: "line\nbreak" },
    { listeners: -1 },
    { app: "<script>" },
    { key: "nope" },
    { requests: "yes" },
  ]) {
    await announce(s, lead, bad);
    assert.equal(lead.sent.at(-1), "refused Invalid listing");
  }
  await announce(s, lead, { name: "Ñandú 🎧 b2b" });
  assert.equal(lead.sent.at(-1), "listed");
  s.allowed.LISTS = false;
  await announce(s, lead);
  assert.match(lead.sent.at(-1), /^refused Too many/);
  const guest = await s.open("guest");
  s.room().webSocketMessage(guest, "announce " + JSON.stringify(entry()));
  assert.equal(guest.readyState, 3);
});

test("caps bound lanes per room, leaders per address and listed rooms", async () => {
  const s = service();
  const lead = await s.open("lead");
  for (let i = 0; i < LANES; i++) {
    await s.open("guest");
    assert.notEqual(await s.open("peer", lead.sent.at(-1)), 410);
  }
  assert.equal(await s.open("guest"), 503);
  s.allowed.LEADS = false;
  assert.equal(
    await s.open("lead", undefined, "2".repeat(64), "5".repeat(64)),
    429,
  );
  s.allowed.LEADS = true;
  for (let i = 0; i < LISTED; i++) {
    const room = i.toString(16).padStart(64, "0");
    const l = await s.open("lead", undefined, "2".repeat(64), room);
    await announce(s, l, {}, room);
    assert.equal(l.sent.at(-1), "listed");
  }
  const extra = await s.open("lead", undefined, "2".repeat(64), "e".repeat(64));
  await announce(s, extra, {}, "e".repeat(64));
  assert.equal(extra.sent.at(-1), "refused The public room list is full");
  await share(s, extra, {}, "e".repeat(64));
  assert.equal(extra.sent.at(-1), "refused The public room list is full");
});

test("an abandoned leader closes after half an hour without lanes", async () => {
  const s = service();
  const lead = await s.open("lead");
  await announce(s, lead);
  now += 20 * 60000;
  await s.room().alarm();
  assert.equal(lead.readyState, 1);
  now += 11 * 60000;
  await s.room().alarm();
  assert.equal(lead.code, 4000);
  await settle();
  assert.deepEqual(await s.list(), []);
});

test("browsers connect only from allowed pages and only as guests", async () => {
  const s = service();
  await s.open("lead");
  const good = { origin: "https://selecta.basicbit.net" };
  const evil = { origin: "https://evil.example" };
  assert.equal((await s.request("/v1/rooms", evil)).status, 403);
  const listed = await s.request("/v1/rooms", good);
  assert.equal(listed.headers.get("access-control-allow-origin"), good.origin);
  const room = "/v1?v=1&room=" + "1".repeat(64);
  assert.equal(
    (await s.request(room, { upgrade: "websocket", ...evil })).status,
    403,
  );
  assert.equal(
    (await s.request(room, { upgrade: "websocket", ...good })).status,
    101,
  );
  const lead = await s.request("/v1?v=1", {
    upgrade: "websocket",
    "x-selecta-role": "lead",
    "x-selecta-room": "1".repeat(64),
    "x-selecta-owner": "2".repeat(64),
    ...good,
  });
  assert.equal(lead.webSocket.code, 4400);
  assert.equal(
    typeof (await s.open("guest", undefined, undefined, "1".repeat(64), good)),
    "object",
  );
  assert.equal((await s.request("/health", evil)).status, 403);
});

test("a refused browser lane is accepted and closed with a code the page can read", async () => {
  const s = service();
  const page = { upgrade: "websocket", origin: "https://selecta.basicbit.net" };
  const dial = async (query) => {
    const r = await s.request("/v1?" + query, page);
    assert.equal(r.status, 101);
    return r.webSocket.code;
  };
  const room = "room=" + "1".repeat(64);
  assert.equal(await dial("v=1&" + room), 4404);
  const lead = await s.open("lead");
  assert.equal(await dial("v=1&" + room), undefined);
  const page1 = lead.sent.at(-1);
  assert.equal(await dial(room), 4426);
  assert.equal(await dial("v=0&" + room), 4426);
  assert.equal(await dial("v=1&room=nope"), 4400);
  assert.equal(await dial("v=1&x=1&" + room), 4400);
  assert.equal(await dial("v=1&v=2&" + room), 4400);
  // Fill the room with paired lanes, then the next page is told it is full.
  for (let i = 0; i < LANES - 1; i++) {
    await s.open("guest");
    await s.open("peer", lead.sent.at(-1));
  }
  await s.open("peer", page1);
  assert.equal(await dial("v=1&" + room), 4429);
  s.allowed.OPENS = false;
  assert.equal(await dial("v=1&" + room), 4429);
  // Desktop lanes still read HTTP statuses.
  assert.equal(await s.open("guest"), 429);
  s.allowed.OPENS = true;
  assert.equal(await s.open("guest"), 503);
  assert.equal(
    await s.open("guest", undefined, undefined, "4".repeat(64)),
    404,
  );
});

test("the operator can delist a room and pause the directory", async () => {
  const s = service();
  const lead = await s.open("lead");
  await announce(s, lead);
  assert.equal(
    (await s.admin({ delist: "1".repeat(64) }, "wrong")).status,
    404,
  );
  assert.equal((await s.admin({ delist: "1".repeat(64) })).status, 200);
  assert.deepEqual(await s.list(), []);
  await announce(s, lead);
  assert.equal(lead.sent.at(-1), "refused This room cannot be listed");
  await s.admin({ allow: "1".repeat(64) });
  await announce(s, lead);
  assert.equal((await s.list()).length, 1);
  await s.admin({ directory: false });
  assert.deepEqual(await s.list(), []);
  await announce(s, lead);
  assert.equal(lead.sent.at(-1), "refused The public room list is paused");
  await s.admin({ directory: true });
  await announce(s, lead);
  assert.equal(lead.sent.at(-1), "listed");
  delete s.env.ADMIN_TOKEN;
  assert.equal((await s.admin({ directory: false }, "undefined")).status, 404);
});

const lookup = async (s, code) =>
  (await (await s.request("/v1/rooms/" + code)).json()).rooms;
const share = (s, lead, over, room) =>
  s
    .room(room)
    .webSocketMessage(lead, "unlisted " + JSON.stringify(entry(over)));

test("only active share codes reveal an unlisted room and never its owner or extra fields", async () => {
  const s = service(),
    room = "0".repeat(63) + "1";
  const lead = await s.open("lead", undefined, undefined, room);
  assert.deepEqual(await lookup(s, "000000"), []);
  await share(
    s,
    lead,
    { owner: "do not expose", invite: "private", room: "1".repeat(64) },
    room,
  );
  assert.equal(lead.sent.at(-1), "shared");
  assert.deepEqual(await s.list(), []);
  assert.deepEqual(await lookup(s, "000000"), [
    { ...entry(), room, started: now },
  ]);
  assert.deepEqual(await lookup(s, "000001"), []);
  const ws = await s.request("/v1/rooms/000000", { upgrade: "websocket" });
  assert.equal(ws.status, 101);
  now += EXPIRY;
  assert.deepEqual(await lookup(s, "000000"), []);
  await share(s, lead, {}, room);
  await s.room(room).webSocketMessage(lead, "unlist");
  assert.deepEqual(await lookup(s, "000000"), []);
});
test("public and unlisted collisions are ambiguous, refreshing and changing visibility replace the same entry", async () => {
  const s = service();
  const first = "0000000001" + "a".repeat(54),
    second = (36 ** 6 + 1).toString(16).padStart(10, "0") + "b".repeat(54);
  const a = await s.open("lead", undefined, undefined, first),
    b = await s.open("lead", undefined, undefined, second);
  await announce(s, a, {}, first);
  assert.equal((await lookup(s, "000001"))[0].room, first);
  await share(s, b, {}, second);
  assert.deepEqual(await lookup(s, "000001"), []);
  assert.deepEqual(
    (await s.list()).map((r) => r.room),
    [first],
  );
  await share(s, a, {}, first);
  assert.deepEqual(await s.list(), []);
  assert.deepEqual(await lookup(s, "000001"), []);
  s.room(first).webSocketClose(a);
  await settle();
  assert.equal((await lookup(s, "000001"))[0].room, second);
  const key = "c".repeat(64);
  await announce(s, b, { key }, second);
  assert.equal((await s.list())[0].key, key);
  assert.equal((await lookup(s, "000001"))[0].key, key);
  s.allowed.LISTS = false;
  await share(s, b, {}, second);
  assert.deepEqual(await s.list(), []);
  assert.deepEqual(await lookup(s, "000001"), []);
});
test("late announcements cannot undo key rotation or unlisting", async () => {
  const s = service(),
    room = "0".repeat(64);
  const lead = await s.open("lead", undefined, undefined, room);
  const limit = s.env.LISTS.limit;
  for (const operation of ["rotate", "unlist"]) {
    const wait = Promise.withResolvers();
    s.env.LISTS.limit = () => wait.promise;
    const stale = announce(s, lead, {}, room);
    s.env.LISTS.limit = limit;
    const key = "a".repeat(64);
    if (operation === "rotate") await share(s, lead, { key }, room);
    else await s.room(room).webSocketMessage(lead, "unlist");
    wait.resolve({ success: true });
    await stale;
    assert.deepEqual(await s.list(), []);
    const matches = await lookup(s, "000000");
    assert.deepEqual(
      matches.map((r) => r.key),
      operation === "rotate" ? [key] : [],
    );
  }
});
test("a retired leader cannot overwrite or delete a replacement's listing", async () => {
  const s = service();
  const old = await s.open("lead");
  await announce(s, old);
  const current = await s.open("lead");
  await share(s, current);
  await announce(s, old);
  assert.deepEqual(await s.list(), []);
  await announce(s, current, { name: "Replacement" });
  s.room().webSocketClose(old);
  await settle();
  assert.equal((await s.list())[0].name, "Replacement");
});
test("share lookup guards origin, code format, listing validation, blocking, and rate limits", async () => {
  const s = service(),
    room = "0".repeat(64),
    path = "/v1/rooms/000000";
  const lead = await s.open("lead", undefined, undefined, room);
  const guest = await s.open("guest", undefined, undefined, room);
  await share(s, guest, {}, room);
  assert.deepEqual(await lookup(s, "000000"), []);
  await share(s, lead, { key: "bad" }, room);
  assert.equal(lead.sent.at(-1), "refused Invalid listing");
  await share(s, lead, {}, room);
  assert.equal(
    (await s.request(path, { origin: "https://example.com" })).status,
    403,
  );
  assert.equal((await s.request(path + "X")).status, 404);
  assert.equal((await s.request(path + "?room=" + room)).status, 404);
  const page = { origin: "https://selecta.basicbit.net" };
  const r = await s.request(path, page);
  assert.equal(r.headers.get("access-control-allow-origin"), page.origin);
  assert.equal(r.headers.get("cache-control"), "no-store");
  await s.admin({ delist: room });
  assert.deepEqual(await lookup(s, "000000"), []);
  await share(s, lead, {}, room);
  assert.match(lead.sent.at(-1), /^refused/);
  s.allowed.OPENS = false;
  const denied = await s.request(path, page);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get("access-control-allow-origin"), page.origin);
});
