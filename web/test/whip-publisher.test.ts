import assert from "node:assert/strict";
import { test } from "node:test";
import { connectWhip, type WhipOptions } from "../src/whip-client.ts";
import { destination, type WhipRequest } from "../src/whip-http.ts";
import { supportsWhip, whipHost } from "../src/whip-publisher.ts";

const endpoint = "https://ingest.example:8443/live/program";
const fakeToken = ["test", "only"].join(".");
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function answer(
  location: string | null = "session/1",
  body = "v=0\r\n",
  type = "application/sdp; charset=UTF-8",
) {
  const headers = new Headers({ "Content-Type": type });
  if (location !== null) headers.set("Location", location);
  return new Response(body, { status: 201, headers });
}

function track(kind: string) {
  return Object.assign(new EventTarget(), {
    kind,
    enabled: true,
    readyState: "live",
  });
}

class Peer extends EventTarget {
  localDescription = {
    sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtcp-mux\r\na=rtcp-mux-only\r\nm=video 0 UDP/TLS/RTP/SAVPF 96\r\na=rtcp-mux\r\n",
  };
  iceGatheringState = "complete";
  connectionState = "new";
  autoConnect = true;
  closed = 0;
  remote?: RTCSessionDescriptionInit;
  senders: {
    track: MediaStreamTrack;
    init: RTCRtpTransceiverInit;
    currentDirection: string;
  }[] = [];

  addTransceiver(track: MediaStreamTrack, init: RTCRtpTransceiverInit) {
    const sender = { track, init, currentDirection: "sendonly" };
    this.senders.push(sender);
    return sender;
  }
  async setLocalDescription() {}
  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remote = description;
    if (this.autoConnect) this.state("connected");
  }
  state(value: string) {
    this.connectionState = value;
    this.dispatchEvent(new Event("connectionstatechange"));
  }
  close() {
    this.closed++;
    this.state("closed");
  }
}

function fixture() {
  const peer = new Peer();
  const controller = new AbortController();
  const tracks = [track("video"), track("audio")];
  const ended: string[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  const config: RTCConfiguration[] = [];
  const options: WhipOptions = {
    confirmed: true,
    stream: { getTracks: () => tracks } as unknown as MediaStream,
    signal: controller.signal,
    onEnded: (message) => ended.push(message),
  };
  const server: { handle: WhipRequest } = {
    handle: async (_, init) =>
      init.method === "POST" ? answer() : new Response(null, { status: 204 }),
  };
  const start = (url = endpoint) =>
    connectWhip(url, options, {
      create: (input) => {
        config.push(input);
        return peer as unknown as RTCPeerConnection;
      },
      request: (url, init) => {
        calls.push({ url, init });
        return server.handle(url, init);
      },
    });
  return {
    start,
    peer,
    options,
    controller,
    tracks,
    ended,
    calls,
    server,
    config,
  };
}

test("loading the module never starts a peer and an invalid destination stays unavailable", async () => {
  assert.equal(whipHost(), undefined);
  assert.equal(supportsWhip(), false);
  assert.equal(destination(endpoint)?.host, "ingest.example:8443");
  const f = fixture();
  for (const address of [
    "",
    "http://ingest.example",
    endpoint + "?query",
    endpoint + "#fragment",
    "https://user@ingest.example",
  ]) {
    await assert.rejects(f.start(address), /HTTPS WHIP/);
  }
  assert.equal(f.config.length, 0);
});

test("only an explicitly confirmed, live audio and video pair can start a session", async () => {
  const f = fixture();
  for (const confirmed of [undefined, false, 1, "true"]) {
    Object.assign(f.options, { confirmed });
    await assert.rejects(f.start(), /cancelled/);
  }
  f.options.confirmed = true;
  for (const token of ["Bearer " + fakeToken, "a\nb", " ", "a".repeat(4097)]) {
    f.options.token = token;
    await assert.rejects(f.start(), /access token/);
  }
  f.options.token = undefined;
  for (const limit of [0, -1, Infinity, NaN, 1.5, 4_294_968]) {
    f.options.maxVideoKbps = limit;
    await assert.rejects(f.start(), /bitrate/);
  }
  f.options.maxVideoKbps = undefined;
  f.tracks[0].enabled = false;
  await assert.rejects(f.start(), /live Program/);
  f.tracks[0].enabled = true;
  f.tracks[0].readyState = "ended";
  await assert.rejects(f.start(), /live Program/);
  f.tracks[0].readyState = "live";
  f.tracks[1].kind = "video";
  await assert.rejects(f.start(), /live Program/);
  f.tracks[1].kind = "audio";
  f.tracks.push(track("audio"));
  await assert.rejects(f.start(), /live Program/);
  f.tracks.splice(1);
  await assert.rejects(f.start(), /live Program/);
  f.controller.abort();
  await assert.rejects(f.start(), /cancelled/);
  assert.equal(f.config.length, 0);
  assert.equal(f.calls.length, 0);
});

test("waits for complete ICE and a connected send-only pair, then deletes the one session", async () => {
  const f = fixture();
  f.options.token = fakeToken;
  f.options.maxVideoKbps = 5000;
  f.peer.autoConnect = false;
  f.peer.iceGatheringState = "gathering";
  let live = false;
  const starting = f.start().then((session) => {
    live = true;
    return session;
  });
  await tick();
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.config, [
    { iceServers: [], bundlePolicy: "max-bundle", rtcpMuxPolicy: "require" },
  ]);
  assert.deepEqual(
    f.peer.senders.map((s) => [
      s.track.kind,
      s.init.direction,
      s.init.streams?.[0] === f.options.stream,
      s.init.sendEncodings,
    ]),
    [
      ["audio", "sendonly", true, undefined],
      ["video", "sendonly", true, [{ maxBitrate: 5000000 }]],
    ],
  );
  f.peer.localDescription.sdp += "a=end-of-candidates\r\n";
  f.peer.iceGatheringState = "complete";
  f.peer.dispatchEvent(new Event("icegatheringstatechange"));
  await tick();
  assert.equal(live, false);
  const post = f.calls[0];
  assert.equal(post.url, endpoint);
  assert.equal(post.init.method, "POST");
  assert.equal(
    new Headers(post.init.headers).get("Content-Type"),
    "application/sdp",
  );
  assert.equal(new Headers(post.init.headers).get("Accept"), "application/sdp");
  assert.match(String(post.init.body), /a=end-of-candidates/);
  assert.equal(String(post.init.body).match(/a=rtcp-mux-only/g)?.length, 2);
  assert.equal(
    f.peer.localDescription.sdp.match(/a=rtcp-mux-only/g)?.length,
    1,
  );
  assert.deepEqual(f.peer.remote, { type: "answer", sdp: "v=0\r\n" });
  f.peer.state("connected");
  const session = await starting;
  assert.deepEqual(Object.keys(session).sort(), ["stats", "stop"]);
  const stop = session.stop();
  assert.equal(stop, session.stop());
  assert.equal(f.peer.closed, 1);
  await stop;
  assert.equal(f.calls.length, 2);
  const remove = f.calls[1];
  assert.equal(remove.url, "https://ingest.example:8443/live/session/1");
  assert.equal(remove.init.method, "DELETE");
  assert.equal(remove.init.body, undefined);
  assert.equal(remove.init.keepalive, true);
  assert.equal(new Headers(remove.init.headers).has("If-Match"), false);
  for (const { url, init } of f.calls) {
    assert.equal(init.credentials, "omit");
    assert.equal(init.mode, "cors");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer " + fakeToken,
    );
    assert.ok(
      !url.includes(fakeToken) && !String(init.body).includes(fakeToken),
    );
  }
  assert.deepEqual(f.ended, []);
  assert.deepEqual(await session.stats(), {});
});

test("no token or bitrate request sends neither authorization nor fixed encoding controls", async () => {
  const f = fixture();
  const session = await f.start();
  f.controller.abort();
  await session.stop();
  assert.equal(f.peer.closed, 1);
  assert.equal(f.peer.senders[1].init.sendEncodings, undefined);
  assert.equal(f.calls.length, 2);
  for (const { init } of f.calls)
    assert.equal(new Headers(init.headers).has("Authorization"), false);
  assert.deepEqual(f.ended, []);
});

test("unsafe or invisible session locations cannot receive credentials or a DELETE", async () => {
  for (const location of [
    null,
    "",
    endpoint,
    "http://ingest.example:8443/a",
    "blob:https://ingest.example:8443/a",
    "//elsewhere.example/a",
    "https://ingest.example/a",
    "https://user@ingest.example:8443/a",
    "/a?token",
    "/a#part",
    "/a/" + fakeToken,
    "/a/id-" + fakeToken,
    "/a/" + fakeToken.replace(".", "%2E"),
    "/a\\",
  ]) {
    const f = fixture();
    f.options.token = fakeToken;
    f.server.handle = async () => answer(location);
    await assert.rejects(f.start(), /safe session URL/);
    assert.equal(f.calls.length, 1);
    assert.equal(f.peer.remote, undefined);
    assert.equal(f.peer.closed, 1);
  }
});

test("offer errors exclude server details, URLs and tokens", async () => {
  for (const status of [0, 200, 307, 401, 403, 500]) {
    const f = fixture();
    f.options.token = fakeToken;
    f.server.handle = async () => {
      if (!status) throw Error(endpoint + fakeToken);
      return new Response(endpoint + fakeToken, {
        status,
        headers: { Location: "/session" },
      });
    };
    const reason = !status
      ? /Could not reach WHIP/
      : [401, 403].includes(status)
        ? /denied access/
        : /rejected the stream/;
    await assert.rejects(f.start(), (error: Error) => {
      assert.match(error.message, reason);
      assert.ok(
        !error.message.includes(fakeToken) && !error.message.includes(endpoint),
      );
      return true;
    });
    assert.equal(f.calls.length, 1);
    assert.equal(f.peer.closed, 1);
  }
});

test("a created session is deleted even when its answer fails or rejects one track", async () => {
  for (const fault of ["content-type", "body", "browser", "audio", "video"]) {
    const f = fixture();
    f.server.handle = async (_, init) => {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return answer(
        "/session",
        fault === "body" ? fakeToken : "v=0\r\n",
        fault === "content-type" ? "text/plain" : "application/sdp",
      );
    };
    f.peer.setRemoteDescription = async () => {
      if (fault === "browser") throw Error(fakeToken);
      f.peer.senders[fault === "audio" ? 0 : 1].currentDirection = "inactive";
    };
    await assert.rejects(
      f.start(),
      /SDP answer|negotiation failed|must accept both/,
    );
    assert.deepEqual(
      f.calls.map((call) => call.init.method),
      ["POST", "DELETE"],
    );
    assert.equal(f.peer.closed, 1);
    assert.deepEqual(f.ended, []);
  }
});

test("unbounded answers are rejected and their session is closed before remote negotiation", async () => {
  const f = fixture();
  f.server.handle = async (_, init) =>
    init.method === "POST"
      ? answer("/session", "v=0\r\n" + "x".repeat(256 * 1024))
      : new Response(null, { status: 204 });
  await assert.rejects(f.start(), /too large/);
  assert.equal(f.peer.remote, undefined);
  assert.equal(f.peer.closed, 1);
  assert.deepEqual(
    f.calls.map((c) => c.init.method),
    ["POST", "DELETE"],
  );
});

test("stopping during remote negotiation cancels the known session without waiting for the peer", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<void>();
  f.peer.setRemoteDescription = () => pending.promise;
  const start = f.start();
  await tick();
  f.controller.abort();
  await assert.rejects(start, /cancelled/);
  pending.resolve();
  await tick();
  assert.equal(f.peer.closed, 1);
  assert.deepEqual(
    f.calls.map((c) => c.init.method),
    ["POST", "DELETE"],
  );
  assert.deepEqual(f.ended, []);
});

test("cancelling a pending request closes the peer immediately and cleans up a late 201", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<Response>();
  f.server.handle = async (_, init) =>
    init.method === "POST"
      ? pending.promise
      : new Response(null, { status: 204 });
  const start = f.start();
  await tick();
  f.controller.abort();
  assert.equal(f.peer.closed, 1);
  assert.equal(f.calls[0].init.signal?.aborted, true);
  await assert.rejects(start, /cancelled/);
  pending.resolve(answer());
  await tick();
  assert.deepEqual(
    f.calls.map((c) => c.init.method),
    ["POST", "DELETE"],
  );
  assert.equal(f.peer.remote, undefined);
  assert.deepEqual(f.ended, []);
});

test("ICE and setup timeouts close the peer without starting an incomplete stream", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const mode of ["gather", "connect", "hang"]) {
    const f = fixture();
    f.peer.autoConnect = false;
    if (mode === "gather") f.peer.iceGatheringState = "gathering";
    if (mode === "hang")
      f.peer.setLocalDescription = () => new Promise<void>(() => {});
    const start = f.start();
    await tick();
    t.mock.timers.tick(mode === "gather" ? 5000 : 20000);
    await assert.rejects(
      start,
      mode === "gather" ? /ICE candidates/ : /too long/,
    );
    assert.equal(f.peer.closed, 1);
    assert.equal(f.calls.length, mode === "connect" ? 2 : 0);
    assert.deepEqual(f.ended, []);
  }
});

test("transient disconnects recover, permanent failures and ended tracks shut down once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cause of ["failed", "disconnected", "ended"]) {
    const f = fixture();
    const session = await f.start();
    f.peer.state("disconnected");
    t.mock.timers.tick(4000);
    f.peer.state("connected");
    t.mock.timers.tick(5000);
    assert.equal(f.peer.closed, 0);
    if (cause === "ended") f.tracks[0].dispatchEvent(new Event("ended"));
    else f.peer.state(cause);
    t.mock.timers.tick(5000);
    f.peer.state("failed");
    f.controller.abort();
    await session.stop();
    assert.equal(f.ended.length, 1);
    assert.equal(f.peer.closed, 1);
    assert.equal(f.calls.length, 2);
  }
});

test("a browser close error stays private and cannot skip remote cleanup", async () => {
  const f = fixture();
  const session = await f.start();
  f.peer.close = () => {
    throw Error(fakeToken);
  };
  await assert.rejects(
    session.stop(),
    /could not confirm the WebRTC connection closed/,
  );
  assert.deepEqual(
    f.calls.map((c) => c.init.method),
    ["POST", "DELETE"],
  );
});

test("local sending stops even if the server does not acknowledge DELETE", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cause of ["rejected", "timeout", "ignores cancellation"]) {
    const f = fixture();
    const session = await f.start();
    f.server.handle = async (_, init) => {
      if (cause === "rejected") return new Response(fakeToken, { status: 500 });
      if (cause === "ignores cancellation")
        return new Promise<Response>(() => {});
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(Error(fakeToken))),
      );
    };
    const stopping = session.stop();
    assert.equal(f.peer.closed, 1);
    t.mock.timers.tick(4000);
    await assert.rejects(stopping, /Stopped sending.*did not confirm/);
    assert.equal(f.calls.length, 2);
    assert.equal(stopping, session.stop());
  }
});
