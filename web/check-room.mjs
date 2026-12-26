// A browser DJ in a room, end to end, through a local relay (`wrangler dev`,
// as web/check-relay.mjs). The other party is the desktop's room code in a
// native process (web/wasm/examples/web-host.rs: the desktop clock and DJ
// session, with a paced output thread); headless Edge, muted, runs the site.
//
//   a. The host plays a generated 174 BPM track on deck A. A practice page
//      joins by code through the B2B dialog, takes deck B with its own
//      generated 174 BPM track, syncs and plays it over A for `minutes`.
//      The host's master is compared with a native render of its events;
//      B's beats are timed against A's in that master, and the page's own
//      output against the host's (when each mixer second was heard).
//   c. A listener page joins by code meanwhile; its mix is compared with the
//      host's.
//   e. The reference double: B cued 16 bars before its drop, started
//      fader-down, the bass swapped at the drop, closed four bars, back four,
//      stopped; A's moves on the host, B's in the page, all on the beat.
//   d. A second desktop DJ joins, the host passes it the clock, then it is
//      removed and the room code changes; the page stays in the room.
//   f. The page's sockets drop mid-set while a load and a play are pressed.
//   b. A listener from the public list asks to play, the host accepts, and
//      the same page becomes the desk and plays a deck without a reload.
//
//   node web/check-room.mjs [minutes=5]
//
// Writes work/room-check/<run>/: result.json, screenshots at 1440x900.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { browser, collector, compare, controls, serve } from "./cdp.mjs";

const root = join(import.meta.dirname, "..");
const minutes = Number(process.argv[2] ?? 5);
// Optionally only some steps, by letter ("de"); joining and taking deck B
// always run.
const only = process.argv[3] ?? "abcdefpn";
const relayPort = Number(process.env.SELECTA_TEST_RELAY_PORT ?? 8799);
const relay = `127.0.0.1:${relayPort}`;
const run = join(
  root,
  "work",
  "room-check",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
mkdirSync(run, { recursive: true });
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const site = join(run, "site");
const must = (r) => r.status === 0 || process.exit(r.status ?? 1);
const RATE = 48000;
const BEAT = (RATE * 60) / 174;
const BAR = 4 * BEAT;

must(
  spawnSync(
    process.execPath,
    [join(import.meta.dirname, "build.mjs"), "--outDir", site, "--emptyOutDir"],
    { stdio: "inherit", env: { ...process.env, VITE_SELECTA_RELAY: relay } },
  ),
);
must(
  spawnSync(
    "cargo",
    ["build", "--locked", "--release", "-p", "selecta-web", "--examples"],
    { cwd: root, stdio: "inherit" },
  ),
);

// Two 174 BPM click tracks with a beat on frame 0: A sounds only on the left
// (a low thump), B only on the right (a high click, louder on each bar's
// first beat), so the master shows each deck's beats apart.
function track(path, left, seconds) {
  const frames = RATE * seconds;
  const data = Buffer.alloc(44 + frames * 4);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + frames * 4, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(frames * 4, 40);
  for (let f = 0; f < frames; f++) {
    const n = Math.floor(f / BEAT);
    const t = (f - Math.ceil(n * BEAT)) / RATE;
    let v = 0;
    if (t >= 0 && t < 0.06) {
      v = left
        ? 0.6 * Math.sin(2 * Math.PI * 110 * t) * Math.exp(-t * 40)
        : (n % 4 ? 0.3 : 0.6) *
          Math.sin(2 * Math.PI * 2500 * t) *
          Math.exp(-t * 120);
    }
    const s = Math.round(v * 32767);
    data.writeInt16LE(left ? s : 0, 44 + f * 4);
    data.writeInt16LE(left ? 0 : s, 46 + f * 4);
  }
  writeFileSync(path, data);
  return createHash("sha256").update(data).digest("hex");
}
const music = join(run, "music");
mkdirSync(music);
const seconds = minutes * 60 + 720;
const idA = track(join(music, "Room A 174.wav"), true, seconds);
const idB = track(join(music, "Room B 174.wav"), false, seconds);

const sharedPath = join(run, "Shared demo.wav");
const sharedId = only.includes("s") ? track(sharedPath, true, 35) : "";
const server = await serve(site);
const origin = `http://127.0.0.1:${server.address().port}`;
// Only the process tree started here is ever stopped.
const wrangler = spawn(
  "npx",
  [
    "--yes",
    "wrangler@4",
    "dev",
    "--config",
    "Rooms/wrangler.jsonc",
    "--ip",
    "127.0.0.1",
    "--port",
    String(relayPort),
    "--local",
    "--var",
    "LOCAL_HTTP:1",
    "--var",
    `ORIGINS:${origin}`,
    "--show-interactive-dev-session=false",
  ],
  {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    shell: true,
    windowsHide: true,
  },
);
const stopRelay = () =>
  process.platform === "win32"
    ? spawnSync("taskkill", ["/pid", String(wrangler.pid), "/t", "/f"], {
        stdio: "ignore",
      })
    : wrangler.kill();

const results = { minutes, steps: [] };
let host;
let edge;
let other;
const failed = [];
const step = async (name, f) => {
  if (
    !name.startsWith("a. join") &&
    !name.startsWith("a. take") &&
    !only.includes(name[0])
  )
    return;
  const t = Date.now();
  console.log("step: " + name);
  try {
    const value = await f();
    results.steps.push({
      name,
      ok: true,
      ms: Date.now() - t,
      ...(value ?? {}),
    });
  } catch (e) {
    results.steps.push({ name, ok: false, error: String(e?.stack ?? e) });
    failed.push(name);
    console.error(name + ": " + (e?.stack ?? e));
  }
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 2));
};
const check = (ok, what) => {
  if (!ok) throw Error(what);
};
try {
  const started = Date.now();
  for (;;) {
    try {
      if ((await fetch(`http://${relay}/health`)).ok) break;
    } catch {
      // Still starting.
    }
    if (Date.now() - started > 120000)
      throw Error("The local relay did not start");
    await delay(500);
  }

  // The desktop side.
  host = spawn(
    join(target, "release/examples/web-host.exe"),
    [
      run,
      String(seconds + 600),
      "relay",
      "Room check",
      "own",
      join(music, "Room A 174.wav"),
      ...(sharedId ? [sharedPath] : []),
    ],
    {
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, SELECTA_ROOMS_LOCAL: relay },
    },
  );
  const hostLog = [];
  const events = [];
  const waiters = new Set();
  createInterface({ input: host.stdout }).on("line", (line) => {
    if (line.startsWith("EVENT ")) events.push(JSON.parse(line.slice(6)));
    else hostLog.push(line);
    waiters.forEach((w) => w());
  });
  const hostLine = (re, ms = 20000, from = hostLog.length) =>
    new Promise((ok, fail) => {
      const t = setTimeout(() => {
        waiters.delete(test);
        fail(
          Error("Host never said " + re + ": " + hostLog.slice(-5).join(" | ")),
        );
      }, ms);
      const test = () => {
        const hit = hostLog.slice(from).find((l) => re.test(l));
        if (!hit) return;
        clearTimeout(t);
        waiters.delete(test);
        ok(hit);
      };
      waiters.add(test);
      test();
    });
  const say = async (command, ms = 20000) => {
    const from = hostLog.length;
    host.stdin.write(command + "\n");
    const line = await hostLine(/^(OK|ERROR) /, ms, from);
    if (line.startsWith("ERROR")) throw Error(command + ": " + line);
  };
  const hostFrame = async () => {
    const from = hostLog.length;
    host.stdin.write("frame\n");
    const t = Date.now();
    const line = await hostLine(/^FRAME /, 5000, from);
    return { frame: Number(line.slice(6)), at: (t + Date.now()) / 2 };
  };
  let code = (await hostLine(/^INVITE /, 90000)).slice(7);
  // Deck A's first beat: the host's play on deck A.
  const aPlay = () =>
    events.find((e) => e.side === 0 && e.op === "play" && e.who !== "system");
  while (!aPlay()) await delay(50);
  const aStart = aPlay().at;

  edge = await browser(join(run, "browser"), run, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  // The listeners are other people: another browser, its own processes.
  other = await browser(join(run, "browser-2"), run, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  const D = edge.page;
  const d = controls(D);
  await D.call("Page.enable");
  await d.size(1440, 900);
  const has = (p, text) =>
    p.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
  const waitFor = async (what, test, ms = 30000) => {
    const t = Date.now();
    for (;;) {
      const v = await test();
      if (v) return v;
      if (Date.now() - t > ms) throw Error("Timed out: " + what);
      await delay(100);
    }
  };
  const room = (s) => s.room;
  const deck = (s, i) => s.view.board.decks[i];
  const control = (p, change) =>
    p.evaluate(
      `selectaRead("request", { req: { cmd: "control", change: ${JSON.stringify(change)} } }).then(() => null, (e) => String(e))`,
    );
  // A button press on the next beat, as Quantize does, for the deck's
  // current edit.
  const press = async (p, side, op, value, nextBeat = true) => {
    const s = await controls(p).read("snapshot");
    const dk = deck(s, side);
    return control(p, {
      side,
      op,
      value,
      id: dk.id,
      rev: dk.rev,
      next_beat: nextBeat,
    });
  };
  const loadFile = async (p, name) => {
    const { root: doc } = await p.call("DOM.getDocument", { depth: -1 });
    const { nodeId } = await p.call("DOM.querySelector", {
      nodeId: doc.nodeId,
      selector: "[data-id=music-files]",
    });
    await p.call("DOM.setFileInputFiles", {
      nodeId,
      files: [join(music, name)],
    });
  };
  const collected = [];
  const collect = async (p) => {
    const list = await p.evaluate("selectaProofs()");
    collected.push(...list);
    return list.length;
  };

  // Exercise the UI event handler and the native host, not just the snapshot.
  const checkPointers = async (page, label) => {
    const target =
      [..."a.fader"].reduce(
        (n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619),
        2166136261,
      ) >>> 0;
    const position = await page.evaluate(`(() => {
      const r=document.querySelector('[data-midi="a.fader"]').getBoundingClientRect();
      return {x:r.left+r.width/2, y:r.top+r.height/4};
    })()`);
    const cursor = hostLine(
      new RegExp("^POINTER " + target + " [0-9]+ [0-9]+ false " + label + "$"),
      5000,
    );
    await page.call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...position,
    });
    const [, , x, y] = (await cursor).split(" ").map(Number);
    check(
      Math.abs(x - 500) < 50 && Math.abs(y - 250) < 20,
      "browser fader coordinates",
    );
    await say("pointer " + target);
    await waitFor(
      "host cursor rendered over fader",
      () =>
        page.evaluate(`(() => {
      const arrow=document.querySelector('.friendPointer:not([hidden])[data-peer="dj-1"]');
      if(!arrow)return false;
      const r=document.querySelector('[data-midi="a.fader"]').getBoundingClientRect();
      const a=arrow.getBoundingClientRect();
      return Math.abs(a.left-r.left-r.width*.225)<3 && Math.abs(a.top-r.top-r.height*.43)<3;
    })()`),
      4000,
    );
    const cleared = hostLine(/^POINTER CLEAR$/, 3500);
    await page.call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 1,
      y: 1,
    });
    await cleared;
    await waitFor(
      "idle cursor hidden",
      () =>
        page.evaluate(
          "!document.querySelector('.friendPointer:not([hidden])')",
        ),
      4000,
    );
  };
  await step(
    "n. direct DJ link accepts a nickname during playback",
    async () => {
      const P = await other.open();
      const guest = controls(P);
      try {
        await P.call("Page.navigate", {
          url: origin + "/app.html#join=" + encodeURIComponent(code),
        });
        await waitFor("nickname", () =>
          P.evaluate(
            '!!document.querySelector(".invitePreview input[type=text]")',
          ),
        );
        await guest.until(
          "playing before rename",
          (s) => s.room?.group && deck(s, 0).playing,
          40000,
        );
        await guest.click(".invitePreview input[type=text]");
        await P.call("Input.insertText", { text: "Named guest" });
        await guest.click("[data-id=watch-live]");
        await waitFor("modal closed", async () => {
          const err = await P.evaluate(
            'document.querySelector(".invitePreview [role=alert]")?.textContent',
          );
          if (err) throw Error(err);
          return P.evaluate('!document.querySelector(".invitePreview")');
        });
        await guest.until(
          "renamed with playback",
          (s) =>
            s.room?.online &&
            s.room.group?.people.some((p) => p.name === "Named guest") &&
            deck(s, 0).playing,
          40000,
        );
        check(
          !events.some((e) => e.op === "pause"),
          "renaming paused the host",
        );
        await guest.click("[data-id=room]");
        await waitFor("room panel", () =>
          P.evaluate('!!document.querySelector(".person")'),
        );
        check(
          await P.evaluate(
            '!document.querySelector(".directInvite, [data-id=copy-dj-code]")',
          ),
          "private code exposed",
        );
        await guest.read("offline", { endShared: true });
      } finally {
        await other.closeTab(P);
      }
    },
  );
  await step("a. join by code as a DJ through the B2B dialog", async () => {
    await D.call("Page.navigate", { url: `${origin}/app.html` });
    await waitFor("page", () =>
      D.evaluate("!!document.querySelector('[data-id=practice-start]')"),
    );
    await D.evaluate(
      `localStorage.setItem("selecta-room-name", "Web DJ"); true`,
    );
    await d.click("[data-id=practice-start]");
    await waitFor(
      "decks",
      () => D.evaluate(`!!document.querySelector("#root .deck")`),
      60000,
    );
    await loadFile(D, "Room B 174.wav");
    await waitFor("track B listed", async () =>
      (await d.read("library")).songs.some((s) => s.id === idB),
    );
    await d.click("[data-id=room]");
    await delay(500);
    await D.shot("a1-b2b-dialog");
    const start = await D.evaluate(
      `(() => { const b = document.querySelector('[data-room-tab=room]'); return { disabled: b.disabled, title: b.closest("form").querySelector(".roomHint")?.textContent }; })()`,
    );
    check(
      start.disabled && /Selecta for Windows/.test(start.title),
      "Start a room should be disabled with a reason",
    );
    await d.click("[data-room-tab=join]");
    await D.evaluate(
      `document.querySelector('[data-id=enter-invite]').focus(); true`,
    );
    await D.call("Input.insertText", { text: code });
    await D.shot("a2-code-entered");
    const t = Date.now();
    await d.click("[data-id=enter-room]");
    const s = await d.until(
      "in the room",
      (s) => room(s)?.online && room(s).role !== "solo",
      30000,
    );
    const joinMs = Date.now() - t;
    // The host supplies deck A. Its source is a DJ role, never a cue library.
    await d.until(
      "remote deck A",
      (s) => !!room(s)?.group?.decks[0]?.source,
      15000,
    );
    await d.click("[data-id=mode-0-hot]");
    await waitFor(
      "remote hot cue pads",
      () =>
        D.evaluate(
          `document.querySelector('[data-id=mode-0-hot]')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('[data-id=pad-0-0]')`,
        ),
      5000,
    );
    await checkPointers(D, "Web DJ");
    await delay(800);
    await d.click("[data-id=mode-0-jump]");
    await D.shot("a3-in-room");
    const me = room(s).group.people.find((p) => p.role === room(s).role);
    check(me.access === "member", "joined as " + me.access);
    await delay(4000);
    const heard = (await D.evaluate("selectaSounds")).find(
      (x) => x.on && x.at > t,
    );
    return {
      join_ms: joinMs,
      first_sound_after_join_ms: heard ? Math.round(heard.at - t) : null,
      role: room(s).role,
      access: me.access,
    };
  });

  await step(
    "p. public guest can point both ways before taking a deck",
    async () => {
      const P = await other.open();
      const guest = controls(P);
      await guest.size(1280, 850);
      await P.call("Page.navigate", { url: origin + "/app.html" });
      await waitFor("guest start", () =>
        P.evaluate("!!document.querySelector('[data-id=practice-start]')"),
      );
      await P.evaluate(
        'localStorage.setItem("selecta-room-name","Web guest");true',
      );
      await guest.click("[data-id=practice-start]");
      await waitFor("guest decks", () =>
        P.evaluate("!!document.querySelector('.deck')"),
      );
      const invite = await waitFor(
        "public listing",
        async () =>
          (await guest.read("public_rooms")).find((r) =>
            r.invite.startsWith("listen/"),
          )?.invite,
      );
      await guest.read("join", {
        invite,
        name: "Web guest",
        attempt: Date.now(),
        profile: null,
      });
      await guest.until(
        "listening on desk",
        (s) =>
          room(s)?.online &&
          room(s).group?.people.some(
            (p) => p.role === room(s).role && p.access === "listener" && p.live,
          ),
        20000,
      );
      await checkPointers(P, "Web guest");
      await other.closeTab(P);
      return { guestPointer: true };
    },
  );

  let bStart = 0;
  await step(
    "a. take deck B, load a 174 BPM track, sync and play over A",
    async () => {
      if (await D.evaluate("!!document.querySelector('[data-id=back-decks]')"))
        await d.click("[data-id=back-decks]");
      await d.until(
        "DJ online before loading",
        (s) =>
          room(s)?.online &&
          room(s).group?.people.some((p) => p.role === room(s).role && p.live),
        15000,
      );
      const refusal = await control(D, { side: 1, op: "select", id: idB });
      check(!refusal, "select refused: " + refusal);
      await d.until(
        "B ready",
        (s) =>
          deck(s, 1).id === idB &&
          deck(s, 1).length > 0 &&
          !room(s).group.decks[1]?.waiting,
        60000,
      );
      await press(D, 1, "sync", 1, false);
      await press(D, 1, "fader", 1, false);
      await delay(300);
      const err = await press(D, 1, "play", 0);
      check(!err, "play refused: " + err);
      await waitFor(
        "host hears B playing",
        () => events.find((e) => e.side === 1 && e.op === "play"),
        10000,
      );
      bStart = events.find((e) => e.side === 1 && e.op === "play").at;
      await D.evaluate("selectaCapture()");
      await delay(1500);
      await D.shot("a4-playing-over-A");
      return { b_play_at: bStart, beats_after_a: (bStart - aStart) / BEAT };
    },
  );

  await step(
    "s. browse a desktop crate and load a host-only track",
    async () => {
      check(
        !(await d.read("library")).songs.some((t) => t.id === sharedId),
        "shared track already local",
      );
      await waitFor("host playlist", () =>
        D.evaluate(`!!document.querySelector('[data-source^="room:"]')`),
      );
      await d.click('[data-source^="room:"]');
      const row = `[data-room-source] [data-track="${sharedId}"]`;
      await waitFor("shared track", () =>
        D.evaluate(`!!document.querySelector(${JSON.stringify(row)})`),
      );
      await d.click(row, "right");
      await waitFor("load action", () =>
        D.evaluate(`!!document.querySelector('[data-load="2"]:enabled')`),
      );
      await D.shot("s1-shared-crate");
      await d.click('[data-load="2"]');
      await delay(800);
      await D.shot("s2-shared-load");
      await d.until(
        "shared deck ready",
        (s) =>
          deck(s, 2).id === sharedId &&
          deck(s, 2).length > 0 &&
          !room(s).group.decks[2]?.waiting,
        45000,
      );
      const before = (await d.read("snapshot")).room.reconnects;
      await D.evaluate("selectaRoomDrop(); true");
      await d.until(
        "reconnected DJ",
        (s) => room(s).online && room(s).reconnects > before,
        30000,
      );
      await waitFor("shared row restored after reconnect", () =>
        D.evaluate(`!!document.querySelector(${JSON.stringify(row)})`),
      );
      return { loaded: true, restored: true };
    },
  );

  // c: a listener tab by code while B plays.
  let L;
  await step(
    "c. a browser listener joins by code and hears the browser DJ",
    async () => {
      L = other.page;
      await controls(L).size(1440, 900);
      await L.call("Page.navigate", { url: `${origin}/?${Date.now()}#check` });
      await waitFor("listener page", () =>
        L.evaluate(
          "document.readyState === 'complete' && !!document.querySelector('main')",
        ),
      );
      await L.evaluate(collector);
      await L.evaluate(`document.querySelector('.headline').focus(); true`);
      await L.call("Input.insertText", { text: code });
      await L.evaluate(`document.querySelector('form button').click(); true`);
      await waitFor("start", () =>
        L.evaluate("!!document.querySelector('.start')"),
      );
      await L.evaluate(`document.querySelector('.start').click(); true`);
      await waitFor(
        "live",
        () =>
          L.evaluate(
            "document.querySelector('.state')?.textContent === 'Live'",
          ),
        30000,
      );
      await delay(20000);
      await L.shot("c1-listener-hears-both-decks");
    },
  );

  await step(`a. ${minutes} minutes of deck B over deck A`, async () => {
    const until = Date.now() + minutes * 60000;
    while (Date.now() < until) {
      await collect(D);
      await delay(2000);
    }
    await collect(D);
    const s = await d.read("snapshot");
    await D.shot("a5-after-the-set");
    return {
      reconnects: room(s).reconnects,
      room_gaps: room(s).group.gaps,
      held_ms: room(s).group.held / 48,
      clock_correction_ppm: room(s).group.correction,
      buffer_ms: room(s).group.buffer_ms,
      audio_thread: await D.evaluate(
        `(() => { const l = selectaLoad; return { seconds: l.length, late_quanta: l.reduce((a, x) => a + x.late, 0), worst_ms: Math.max(...l.map((x) => x.worstMs)), busy_percent_max: Math.max(...l.map((x) => (100 * (x.renderMs + x.commandMs)) / 1000)), per_second: l.map((x) => [x.late, Math.round(x.worstMs)]) }; })()`,
      ),
      room_waits: room(s).group.waits,
      output_latency_ms: await D.evaluate(
        "selectaContext.outputLatency * 1000",
      ),
      base_latency_ms: await D.evaluate("selectaContext.baseLatency * 1000"),
    };
  });

  await step(
    "c. the listener's and the DJ page's mix against the host's",
    async () => {
      await say("proofs " + join(run, "host-proofs.json"));
      const hostProofs = JSON.parse(
        readFileSync(join(run, "host-proofs.json"), "utf8"),
      );
      const listener = compare(hostProofs, await L.evaluate("collected"));
      const dj = compare(hostProofs, collected);
      writeFileSync(
        join(run, "rows.json"),
        JSON.stringify({ listener: listener.rows, dj: dj.rows }),
      );
      delete listener.rows;
      delete dj.rows;
      results.listener_vs_host = listener;
      results.dj_vs_host = dj;
      check(
        listener.audible_seconds > 10,
        `only ${listener.audible_seconds} s of the listener's mix could be compared`,
      );
      check(listener.worst_envelope_error < 1e-3, "the listener's mix differs");
      check(
        dj.audible_seconds > 60,
        `only ${dj.audible_seconds} s of the DJ page's mix could be compared`,
      );
      check(dj.worst_envelope_error < 1e-3, "the DJ page's mix differs");
      return { listener, dj };
    },
  );

  // e: the reference double, on the beat.
  await step("e. the double: A on the host, B in the browser", async () => {
    await press(D, 1, "pause", 0, false);
    await delay(500);
    const { frame, at } = await hostFrame();
    const now = () => frame + ((Date.now() - at) * RATE) / 1000;
    // Bar 0 of the double: a whole bar of A's at least 6 bars ahead.
    const n0 = Math.ceil((now() - aStart) / BAR) + 6;
    const bar = (n) => aStart + (n0 + n) * BAR;
    const at_ = async (n) => {
      // Half a beat before the bar: the press snaps to the bar's beat.
      const wait = ((bar(n) - 0.5 * BEAT - now()) * 1000) / RATE;
      if (wait < 0) throw Error("Late for bar " + n);
      await delay(wait);
    };
    const from = events.length;
    await at_(0);
    // Channel controls stay through a load: close the fader first.
    check(!(await press(D, 1, "fader", 0, false)), "fader refused");
    await d.until("fader down", (s) => deck(s, 1).fader === 0, 5000);
    check(
      !(await control(D, { side: 1, op: "select", id: idB })),
      "select refused",
    );
    await d.until(
      "B cued",
      (s) => deck(s, 1).length > 0 && !room(s).group.decks[1]?.waiting,
      20000,
    );
    // Cue B bass out and synced. A press the room refuses ("Edit changed"
    // while the new load settles) is pressed again.
    const cue = { fader: 0, low: 0, sync: true };
    let cued;
    for (let i = 0; i < 6; i++) {
      cued = deck(await d.read("snapshot"), 1);
      if (cued.fader === 0 && cued.low === 0 && cued.sync) break;
      if (cued.fader !== 0) await press(D, 1, "fader", 0, false);
      if (cued.low !== 0) await press(D, 1, "low", 0, false);
      if (!cued.sync) await press(D, 1, "sync", 1, false);
      await delay(400);
    }
    results.double_cue = {
      fader: cued.fader,
      low: cued.low,
      sync: cued.sync,
      cue,
    };
    check(
      cued.fader === 0 && cued.low === 0 && cued.sync,
      "B not cued: " + JSON.stringify(results.double_cue),
    );
    await at_(16);
    await press(D, 1, "play", 0);
    await at_(32);
    await say("tap 0 low 0");
    await press(D, 1, "fader", 1);
    await press(D, 1, "low", 1);
    await at_(40);
    await press(D, 1, "fader", 0);
    await at_(44);
    await press(D, 1, "fader", 1);
    await at_(48);
    await say("tap 0 low 1");
    await press(D, 1, "pause", 0);
    await delay(2000);
    const want = [
      [16, 1, "play"],
      [32, 0, "low"],
      [32, 1, "fader"],
      [32, 1, "low"],
      [40, 1, "fader"],
      [44, 1, "fader"],
      [48, 0, "low"],
      [48, 1, "pause"],
    ];
    const got = events.slice(from).filter((e) => e.who !== "system");
    const rows = want.map(([n, side, op]) => {
      const e = got.find(
        (x) =>
          x.side === side && x.op === op && Math.abs(x.at - bar(n)) < BAR / 2,
      );
      return {
        bar: n,
        side,
        op,
        at: e?.at ?? null,
        error_frames: e ? e.at - Math.round(bar(n)) : null,
      };
    });
    const plays = got.filter((e) => e.side === 1 && e.op === "play").length;
    const selects = got.filter((e) => e.side === 1 && e.op === "select");
    results.double = {
      base_frame: bar(0),
      rows,
      plays,
      selects: selects.map((e) => e.id),
    };
    check(
      rows.every((r) => r.at !== null && Math.abs(r.error_frames) <= 1),
      "a step missed its bar: " + JSON.stringify(rows),
    );
    check(plays === 1, plays + " plays of B");
    check(
      selects.every((e) => e.id === idB),
      "wrong track",
    );
    return results.double;
  });

  await step(
    "d. a new room code, then a host handoff, with the browser DJ in",
    async () => {
      // Deck B plays through it all.
      if (!deck(await d.read("snapshot"), 1).playing) {
        check(!(await press(D, 1, "play", 0, false)), "play refused");
        await d.until("B playing", (s) => deck(s, 1).playing, 10000);
      }
      const before = await d.read("snapshot");
      const people = async (n) =>
        waitFor(
          "people",
          async () =>
            room(await d.read("snapshot")).group.people.filter(
              (p) => p.connected,
            ).length === n,
          30000,
        );
      const count = room(before).group.people.filter((p) => p.connected).length;
      // The host removes a second desktop DJ: the room code changes.
      let t = Date.now();
      await say("friend", 330000);
      results.friend_join_ms = [Date.now() - t];
      await people(count + 1);
      await say("remove");
      const next = await waitFor("new code", async () => {
        const f = hostLog.length;
        host.stdin.write("invite\n");
        const c = (await hostLine(/^INVITE /, 5000, f)).slice(7);
        return c !== code && c;
      });
      const s1 = await d.until(
        "the page has the new code",
        (s) => room(s).online && room(s).invite === next,
        60000,
      );
      await D.shot("d1-after-code-change");
      // The listener that joined by code follows too, even across a drop.
      let listener = null;
      if (L) {
        await L.evaluate("window.selectaDrop(); true");
        await waitFor(
          "listener back",
          () =>
            L.evaluate(
              "document.querySelector('.state')?.textContent === 'Live'",
            ),
          30000,
        );
        await L.shot("d1b-listener-after-code-change");
        listener = "live after the code change and a drop";
      }
      code = next;
      // The relay opens the new code's room a moment later.
      await delay(5000);
      // A new desktop DJ joins with it, and the host passes it the clock. As
      // a person would, try again when the room says to.
      t = Date.now();
      await say("friend", 330000);
      results.friend_join_ms.push(Date.now() - t);
      await people(count + 1);
      const tries = [];
      for (let i = 0; i < 4; i++) {
        const from = hostLog.length;
        const ok = await say("handoff", 90000).then(
          () => true,
          () => false,
        );
        tries.push(
          (
            await hostLine(/^HANDOFF /, 5000, from).catch(() => "no answer")
          ).slice(8),
        );
        if (ok) break;
        await delay(3000);
      }
      results.handoff_tries = tries;
      // The next clock has a new code.
      code = await waitFor("code after the handoff", async () => {
        const f = hostLog.length;
        host.stdin.write("invite\n");
        const c = (await hostLine(/^INVITE /, 5000, f)).slice(7);
        return c !== code && c;
      });
      check(
        tries.at(-1)?.startsWith("done"),
        "the handoff never completed: " + tries.join(" | "),
      );
      await delay(3000);
      const s2 = await d.until(
        "still in after the handoff",
        (s) => room(s).online,
        30000,
      );
      await D.shot("d2-after-handoff");
      check(
        room(s2).role === room(before).role,
        "the page came back as someone else",
      );
      check(
        room(s2).group.timing.leader !== room(before).group.timing.leader,
        "the clock did not move",
      );
      const audio = await waitFor(
        "B still sounding",
        async () => {
          const s = await d.read("snapshot");
          return deck(s, 1).playing && room(s).online && s;
        },
        10000,
      );
      return {
        role: room(s2).role,
        leader_before: room(before).group.timing.leader,
        leader_after: room(s2).group.timing.leader,
        reconnects: [
          room(before).reconnects,
          room(s1).reconnects,
          room(s2).reconnects,
        ],
        b_playing: deck(audio, 1).playing,
        listener,
      };
    },
  );

  await step(
    "f. the browser DJ's sockets drop mid-set during a load and a play",
    async () => {
      await press(D, 1, "play", 0, false);
      await delay(2000);
      const from = events.length;
      await D.evaluate("selectaRoomDrop(); true");
      // A load and a play pressed while offline are refused, never queued.
      const load = await control(D, { side: 2, op: "select", id: idB });
      const play = await press(D, 1, "play", 0, false);
      const s = await d.until("back in", (s) => room(s).online, 30000);
      await delay(3000);
      const got = events.slice(from).filter((e) => e.who !== "system");
      results.drop = {
        offline_load: load,
        offline_play: play,
        events_after: got,
      };
      check(
        !got.some((e) => e.op === "select" || e.op === "play"),
        "a press made offline reached the room",
      );
      return {
        offline_load: load,
        offline_play: play,
        reconnects: room(s).reconnects,
      };
    },
  );

  await step(
    "a. record the host's master and render it again natively",
    async () => {
      await say("save " + join(run, "host-take"), 120000);
      const capture = JSON.parse(
        readFileSync(join(run, "host-take.json"), "utf8"),
      );
      const frames = readFileSync(join(run, "host-take.f32")).length / 8;
      const r = spawnSync(
        join(target, "release/examples/practice-replay.exe"),
        [join(run, "host-take.json"), String(frames), run, music],
        { stdio: "inherit" },
      );
      check(r.status === 0, "native render failed");
      const a = new Float32Array(
        readFileSync(join(run, "host-take.f32")).buffer.slice(0),
      );
      const b = new Float32Array(
        readFileSync(join(run, "native.f32")).buffer.slice(0),
      );
      // Where the host's output skipped frames to catch up, its recording
      // holds silence where the mix had sound: those blocks are left out.
      let skippedFrames = 0;
      let worst = 0;
      let envWorst = 0;
      let identical = 0;
      let compared = 0;
      const seg = 480;
      for (let f = 0; f + seg <= Math.min(a.length, b.length) / 2; f += seg) {
        let ea = 0,
          eb = 0,
          same = true,
          diff = 0;
        for (let j = 2 * f; j < 2 * (f + seg); j++) {
          diff = Math.max(diff, Math.abs(a[j] - b[j]));
          same &&= a[j] === b[j];
          ea += Math.abs(a[j]);
          eb += Math.abs(b[j]);
        }
        if (ea === 0 && eb > 0) {
          skippedFrames += seg;
          continue;
        }
        worst = Math.max(worst, diff);
        compared++;
        if (same) identical++;
        envWorst = Math.max(envWorst, Math.abs(ea - eb) / (2 * seg));
      }
      // B's beats against A's in the host's master: onsets on each channel.
      const onsets = (ch) => {
        // The first audible sample at least half a beat after the last one:
        // both tracks start each click on a whole frame.
        const out = [];
        let last = -BEAT;
        for (let f = 0; f < a.length / 2; f++) {
          if (Math.abs(a[2 * f + ch]) > 0.005 && f - last > BEAT / 2) {
            out.push(f + capture.start);
            last = f;
          }
        }
        return out;
      };
      const L = onsets(0);
      const right = onsets(1);
      // Synced over A until the double (later plays are pressed off the beat).
      const doubled = results.double?.base_frame ?? Infinity;
      const R = right.filter((f) => f >= bStart && f < doubled);
      // In the double, B is heard from the drop (bar 32) to bar 40 and again
      // from 44 to 48: its first beat exactly at the drop, none while closed.
      let double = null;
      if (results.double) {
        const bar = (f) => (f - doubled) / BAR;
        const heard = right.filter((f) => bar(f) >= 0 && bar(f) < 50);
        double = {
          first_heard_bar: heard.length ? bar(heard[0]) : null,
          heard_while_closed: heard.filter(
            (f) =>
              (bar(f) > 0 && bar(f) < 31.99) ||
              (bar(f) > 40.01 && bar(f) < 43.99),
          ).length,
          beats_heard: heard.length,
        };
        results.double.master = double;
        check(
          Math.abs(double.first_heard_bar - 32) < 0.001,
          "B's first beat missed the drop: " + JSON.stringify(double),
        );
        check(
          double.heard_while_closed === 0,
          "B heard while closed: " + JSON.stringify(double),
        );
      }
      const offsets = R.map((f) => {
        let best = Infinity;
        for (const g of L) if (Math.abs(g - f) < Math.abs(best)) best = f - g;
        return { at: f, ms: (best * 1000) / RATE };
      }).filter((o) => Math.abs(o.ms) < 100);
      const n = offsets.length;
      const mx = offsets.reduce((s, o) => s + o.at, 0) / n;
      const my = offsets.reduce((s, o) => s + o.ms, 0) / n;
      const slope =
        offsets.reduce((s, o) => s + (o.at - mx) * (o.ms - my), 0) /
        offsets.reduce((s, o) => s + (o.at - mx) ** 2, 0);
      const ms = offsets.map((o) => o.ms).sort((x, y) => x - y);
      return {
        master_seconds: frames / RATE,
        worst_sample_difference: worst,
        worst_10ms_envelope_difference: envWorst,
        bit_identical_10ms_blocks: identical + " of " + compared,
        host_output_skipped_seconds: skippedFrames / RATE,
        b_beats_timed: n,
        b_beat_error_ms: { median: ms[n >> 1], min: ms[0], max: ms[n - 1] },
        b_drift_ms_per_minute: slope * RATE * 60,
        double_in_master: double,
      };
    },
  );

  await step(
    "b. a listener asks to play, is accepted, and becomes the desk",
    async () => {
      const P = await other.open();
      const p = controls(P);
      await p.size(1440, 900);
      // Something plays while the page switches: deck B, from the DJ page.
      if (!deck(await d.read("snapshot"), 1).playing)
        check(!(await press(D, 1, "play", 0, false)), "play refused");
      await P.call("Page.navigate", { url: `${origin}/?${Date.now()}#check` });
      await waitFor("listener page", () =>
        P.evaluate(
          "document.readyState === 'complete' && !!document.querySelector('main')",
        ),
      );
      await P.evaluate(
        collector +
          `; window.quiet = []; window.selectaQuiet = (t) => quiet.push(t); true`,
      );
      await P.evaluate(`document.querySelector('.headline').focus(); true`);
      await P.call("Input.insertText", { text: code });
      await P.evaluate(`document.querySelector('form button').click(); true`);
      await waitFor("start", () =>
        P.evaluate("!!document.querySelector('.start')"),
      );
      await P.evaluate(`document.querySelector('.start').click(); true`);
      await waitFor(
        "live",
        () =>
          P.evaluate(
            "document.querySelector('.state')?.textContent === 'Live'",
          ),
        30000,
      );
      await P.evaluate(
        `document.querySelector('[data-id=request-play]').click(); true`,
      );
      await waitFor("name gate", () =>
        P.evaluate("!!document.querySelector('dialog.nameGate[open]')"),
      );
      await P.evaluate("document.querySelector('.welcomeName').focus(); true");
      await P.call("Input.insertText", { text: "Promoted" });
      await P.evaluate(
        `document.querySelector('dialog.nameGate button[type=submit]').click(); true`,
      );
      await hostLine(/^REQUEST Promoted$/, 30000, 0);
      await P.shot("b1-waiting-for-the-host");
      const t = Date.now();
      await say("accept");
      const phases = [];
      const watch = setInterval(async () => {
        const v = await P.evaluate(
          `typeof selectaRead === "function" ? selectaRead("request", { req: { cmd: "snapshot" } }).then((s) => s.room?.group?.phase ?? s.room?.role, () => "") : ""`,
        ).catch(() => "");
        if (v && phases.at(-1)?.phase !== v)
          phases.push({ phase: v, at: Date.now() });
      }, 40);
      await waitFor(
        "the desk",
        () =>
          P.evaluate(
            `typeof selectaRead === "function" && !!document.querySelector("#root [data-id=room]")`,
          ),
        60000,
      );
      const desk = Date.now() - t;
      await delay(4000);
      const quiet = await P.evaluate("quiet");
      const sounds = await P.evaluate("selectaSounds");
      const lastQuiet = quiet.filter((q) => q > t - 5000).at(-1);
      const firstSound = sounds.find((s) => s.on)?.at;
      const s = await p.read("snapshot");
      await P.shot("b2-the-same-page-is-the-desk");
      const me = room(s).group.people.find((x) => x.role === room(s).role);
      check(me?.access === "member", "promoted as " + me?.access);
      await loadFile(P, "Room B 174.wav");
      await waitFor("imported track", async () =>
        (await p.read("library")).songs.some((s) => s.id === idB),
      );
      check(
        !(await control(P, { side: 2, op: "select", id: idB })),
        "select refused",
      );
      await p.until(
        "C ready",
        (s) => deck(s, 2).length > 0 && !room(s).group.decks[2]?.waiting,
        60000,
      );
      await press(P, 2, "fader", 0.5, false);
      check(!(await press(P, 2, "play", 0)), "play refused");
      await waitFor(
        "host hears C",
        () => events.find((e) => e.side === 2 && e.op === "play"),
        10000,
      );
      await delay(2000);
      await P.shot("b3-promoted-page-plays-deck-C");
      return {
        accept_to_desk_ms: desk,
        hand_over: await P.evaluate("selectaHandOver"),
        phases: (clearInterval(watch), phases),
        last_listener_sound: lastQuiet,
        first_desk_sound: firstSound,
        audio_gap_ms:
          lastQuiet && firstSound ? Math.round(firstSound - lastQuiet) : null,
        role: room(s).role,
        reload: false,
      };
    },
  );

  results.page_proofs = collected.length;
  writeFileSync(join(run, "page-proofs.json"), JSON.stringify(collected));
  results.events = events.length;
  results.console = edge.logs.slice(0, 60);
  results.console_listeners = other.logs.slice(0, 60);
  results.host_log = hostLog.slice(-60);
  // The host writes its per-second digests (wall time) when it ends.
  host.stdin.end();
  host.kill();
  await delay(500);
} finally {
  edge?.close();
  other?.close();
  host?.kill();
  server.close();
  stopRelay();
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 2));
}
console.log(
  JSON.stringify(
    { ...results, console: undefined, host_log: undefined },
    null,
    2,
  ),
);
if (failed.length) {
  console.error(
    `${failed.length} steps failed: ${failed.join("; ")}. See ${join(run, "result.json")}`,
  );
  process.exit(1);
}
console.log("Room check passed: " + run);
