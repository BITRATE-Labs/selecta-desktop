import assert from "node:assert/strict";
import test from "node:test";
import relay, { Room } from "../Rooms/worker.mjs";

// The Worker runtime supplies these globals. Model open/closed and attachment
// state separately from object instances to exercise hibernation and restart.
class Socket {
  readyState = 1;
  sent = [];
  close() {
    this.readyState = 3;
  }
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
};
globalThis.WebSocketRequestResponsePair = class {};
globalThis.Response = class {
  constructor(_, options) {
    Object.assign(this, options);
  }
};

function service() {
  const names = new Map();
  const sockets = [];
  const alarms = [];
  let allowed = true;
  const env = {
    OPENS: { limit: () => ({ success: allowed }) },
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
            waitUntil() {},
            storage: {
              async setAlarm(at, options) {
                alarms.push({ at, options });
              },
            },
          });
        }
        return new Room(names.get(name));
      },
    },
  };
  const id = "1".repeat(64);
  async function open(role, lane, owner = "2".repeat(64), room = id) {
    const headers = new Headers({
      upgrade: "websocket",
      "x-selecta-role": role,
      "x-selecta-room": room,
    });
    if (role !== "guest") headers.set("x-selecta-owner", owner);
    if (lane) headers.set("x-selecta-ticket", lane);
    const result = await relay.fetch(
      { method: "GET", url: "https://example.org/v1", headers },
      env,
    );
    return result.status === 101 ? sockets.at(-1) : result.status;
  }
  return {
    open,
    alarms,
    room: () => env.ROOMS.get(id),
    busy: () => (allowed = false),
  };
}

test("guest cleanup never gates the live clock or postpones an earlier deadline", async () => {
  const s = service();
  await s.open("lead");
  const first = await s.open("guest");
  const next = await s.open("guest");
  const options = { allowConcurrency: true, allowUnconfirmed: true };
  assert.deepEqual(s.alarms, [{ at: first.state.deadline, options }]);
  first.state.deadline = 0;
  await s.room().alarm();
  assert.equal(first.readyState, 3);
  assert.equal(next.readyState, 1);
  assert.deepEqual(s.alarms[1], { at: next.state.deadline, options });
  next.state.deadline = 0;
  await s.room().alarm();
  assert.equal(next.readyState, 3);
  assert.equal(s.alarms.length, 2);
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
  s.busy();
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
