// A guest with only a room link DJs from a browser, end to end, through a
// local relay (`wrangler dev`, as web/check-relay.mjs). The host is the
// desktop's room code in a native process (web/wasm/examples/web-host.rs: the
// desktop clock and DJ session, with a paced output thread). It plays a
// generated 174 BPM track on deck A with key lock at +2% and Auto gain, which
// a late join can only match with the room's exact mix. Headless Edge, muted,
// runs the site.
//
//   join      the link, a name, Join room
//   watch     a public link opens the decks as a listener, with or without autoplay
//   point     cursors both ways
//   messages  deck reactions, DJ messages and expiry with a browser guest
//   load      a file of its own, loaded on deck B from the library, synced
//   listen    someone else listens in another browser, by code
//   wave      the host's track looks like its file once all of it is here, across
//             a drop
//   shared    load from a desktop playlist and find it again after reconnecting
//   play      deck B over deck A for `minutes`
//   double    B stopped, loaded again with its bass out, started 16 bars before
//             its drop with the fader down, the bass swapped at the drop, closed
//             four bars, back four, stopped, every move on the beat
//   scratch   the beat waveform dragged back and forth with the mouse
//   mix       the guest's and the listener's mix against the host's
//   talk      a second guest joins by link, and hears the first in voice chat
//   code      the host removes the second guest, so the room code changes; the
//             guest and the listener stay, the listener also across a drop
//   drop      the guest's sockets drop while a load and a play are pressed
//   handoff   the host passes the clock to another desktop DJ
//   ask       a listener asks to play, the host accepts, and the same page
//             becomes the desk and plays a deck without a reload
//   leave     the guest leaves and the host plays on
//   beats     deck B against deck A in the host's recorded master
//   joins     whatever a listener does that needs a deck asks to join as a DJ,
//             for each of the host's settings, and follows once they are one
//
//   node web/check-room.mjs [minutes=5] [steps, such as talk,code]
//   node web/check-room.mjs 0 watch    public links alone
//
// Writes work/room-check/<run>/: result.json, screenshots at 1440x900.
import { startLocalRelay } from "./check-local-relay.mjs";
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { browser, collector, controls, serve } from "./cdp.mjs";
import { checkMix } from "./check-room-mix.mjs";
import { checkGuests } from "./check-room-guests.mjs";
import { checkWatch } from "./check-room-watch.mjs";

const root = join(import.meta.dirname, "..");
const minutes = Number(process.argv[2] ?? 5);
// DJ scenarios depend on joining, loading and listening. Watch stands alone.
const only = process.argv[3]?.split(",");
const watchOnly = only?.length === 1 && only[0] === "watch";
const required = watchOnly ? [] : ["join", "load", "listen"];
// The listener checks need the first DJ to let go of deck B.
if (only?.includes("joins") && !only.includes("leave")) only.push("leave");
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
const GUEST = "Web DJ";
const SECOND = "Second guest";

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
const seconds = watchOnly ? 120 : minutes * 60 + 720;
const idA = track(join(music, "Room A 174.wav"), true, seconds);
const idB = track(join(music, "Room B 174.wav"), false, seconds);
const idJ = track(join(music, "Joins.wav"), false, 30);
const sharedPath = join(run, "Shared demo.wav");
const sharedId =
  !only || only.includes("shared") ? track(sharedPath, true, 35) : null;

const server = await serve(site);
const origin = `http://127.0.0.1:${server.address().port}`;
const up = () =>
  globalThis.fetch(`http://${relay}/health`).then(
    (r) => r.ok,
    () => false,
  );
// An older one would get the calls and turn this site away.
if (await up()) throw Error("Stop the other relay on " + relay);
const stopRelay = startLocalRelay({ port: relayPort, origin, run });

const results = { minutes, steps: [] };
let host;
let edge;
let other;
const failed = [];
const step = async (name, f) => {
  if (only && !required.includes(name) && !only.includes(name)) return;
  const t = Date.now();
  console.log("step: " + name);
  try {
    const value = await f();
    results.steps.push({ name, ok: true, ms: Date.now() - t, ...value });
  } catch (e) {
    const guest = await edge?.page
      .evaluate(
        `selectaRead("request", { req: { cmd: "snapshot" } }).then(({ room }) => ({
          online: room?.online, reconnects: room?.reconnects, phase: room?.group?.phase,
          interruption: room?.group?.interruption, audio_clock_s: selectaContext.currentTime,
          page_clock_s: performance.now() / 1000 }))`,
      )
      .catch(() => null);
    results.steps.push({
      name,
      ok: false,
      error: String(e?.stack ?? e),
      guest,
    });
    failed.push(name);
    console.error(name + ": " + (e?.stack ?? e));
    // A background tab can stop painting. Still report the failure and close it.
    await Promise.race([
      Promise.all([
        edge?.page.shot("failed-" + name).catch(() => {}),
        other?.page.shot("failed-" + name + "-listener").catch(() => {}),
      ]),
      delay(5000),
    ]);
  }
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 2));
};
const check = (ok, what) => {
  if (!ok) throw Error(what);
};
const waitFor = async (what, test, ms = 30000) => {
  const t = Date.now();
  for (;;) {
    const v = await test();
    if (v) return v;
    if (Date.now() - t > ms) throw Error("Timed out: " + what);
    await delay(100);
  }
};
try {
  await waitFor("the local relay", up, 240000);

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
  // What the host prints for a question: `invite`, `people` or `frame`.
  const ask = async (question) => {
    const word = question.toUpperCase() + " ";
    const answer = hostLine(new RegExp("^" + word), 10000);
    host.stdin.write(question + "\n");
    return (await answer).slice(word.length);
  };
  const people = async () => JSON.parse(await ask("people"));
  await hostLine(/^INVITE /, 90000);
  await waitFor("deck A playing", () =>
    events.some((e) => e.side === 0 && e.op === "play" && e.who !== "system"),
  );
  await say("set 0 lock 1");
  await say("set 0 pitch 2");
  await say("set 0 rider 1");

  const muted = [
    "--mute-audio",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    // Voice chat without a microphone: Chromium's own beeps.
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ];
  edge = await browser(join(run, "browser"), run, muted);
  // The others are other people: another browser, its own processes.
  other = await browser(join(run, "browser-2"), run, muted);
  const D = edge.page;
  const d = controls(D);
  await D.call("Page.enable");
  await d.size(1440, 900);
  const sees = (p, selector) =>
    p.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
  const room = (s) => s.room;
  const deck = (s, i) => s.view.board.decks[i];
  const snapshot = () => d.read("snapshot");
  // A busy computer's page reconnects now and then. A person waits for it.
  const online = (p) => controls(p).until("online", (s) => room(s)?.online);
  const control = (p, change) =>
    p.evaluate(
      `selectaRead("request", { req: { cmd: "control", change: ${JSON.stringify(change)} } }).then(() => null, (e) => String(e))`,
    );
  // A button press for the deck's current edit, on the next beat as Quantize
  // does unless told otherwise.
  const press = async (p, side, op, value, nextBeat = true) => {
    const { id, rev } = deck(await online(p), side);
    return control(p, { side, op, value, id, rev, next_beat: nextBeat });
  };
  // The room can refuse a press while audio is on its way. Press again.
  const play = (p, side) =>
    waitFor("deck " + (side + 1) + " plays", async () => {
      if (deck(await online(p), side).playing) return true;
      await press(p, side, "play", 0);
      await delay(1000);
    });
  // Someone away for over 4 s comes back as a new person, and what they shared
  // as nobody's. They load it again.
  const loadB = async () => {
    await press(D, 1, "pause", 0, false);
    const { rev } = deck(
      await d.until("B stopped", (s) => !deck(s, 1).playing),
      1,
    );
    const refused = await control(D, { side: 1, op: "select", id: idB });
    check(!refused, "select refused: " + refused);
    await d.until(
      "B ready",
      (s) =>
        deck(s, 1).rev > rev &&
        deck(s, 1).length > 0 &&
        !room(s).group.decks[1]?.waiting,
      60000,
    );
  };
  const playB = async () => {
    const s = await online(D);
    if (room(s).group.decks[1]?.source !== room(s).role) await loadB();
    await play(D, 1);
  };
  const addFile = async (p, name = "Room B 174.wav", id = idB) => {
    const { root: doc } = await p.call("DOM.getDocument", { depth: -1 });
    const { nodeId } = await p.call("DOM.querySelector", {
      nodeId: doc.nodeId,
      selector: "[data-id=music-files]",
    });
    await p.call("DOM.setFileInputFiles", {
      nodeId,
      files: [join(music, name)],
    });
    await waitFor("the track in the library", async () =>
      (await controls(p).read("library")).songs.some((s) => s.id === id),
    );
  };
  // The link a DJ copies, a name, Join room, and Try again when it asks to.
  const joinByLink = async (p, name) => {
    const c = controls(p);
    await c.size(1440, 900);
    await p.call("Page.navigate", {
      url: origin + "/#join=" + encodeURIComponent(await ask("invite")),
    });
    const field = ".invitePreview input[type=text]";
    await waitFor("the name field", () => sees(p, field), 60000);
    await c.click(field);
    await p.call("Input.insertText", { text: name });
    await waitFor(
      "the room, before joining",
      async () =>
        (await sees(p, ".invitePreview [role=alert]")) ||
        deck(await c.read("snapshot"), 0).playing,
      60000,
    );
    await p.shot("join-" + name.toLowerCase().replaceAll(" ", "-"));
    await waitFor(
      "joined",
      async () => {
        if (await sees(p, "[data-id=watch-live]:enabled"))
          await c.click("[data-id=watch-live]");
        return !(await sees(p, ".invitePreview"));
      },
      90000,
    );
    return c.until(
      "in the room with that name",
      (s) =>
        room(s)?.online &&
        room(s).group.people.some(
          (x) => x.role === room(s).role && x.name === name,
        ),
    );
  };
  // The listening page by code: `ready` is evaluated before it starts.
  const listen = async (p, ready) => {
    await controls(p).size(1440, 900);
    await p.call("Page.navigate", { url: `${origin}/?${Date.now()}#check` });
    await waitFor("the listening page", () => sees(p, "main .headline"));
    await p.evaluate(ready);
    await p.evaluate(`document.querySelector(".headline").focus(); true`);
    await p.call("Input.insertText", { text: await ask("invite") });
    await controls(p).click("form button");
    await waitFor("the start button", () => sees(p, ".start"));
    await controls(p).click(".start");
    await live(p);
  };
  const live = (p) =>
    waitFor("the listener is live", () =>
      p.evaluate(`document.querySelector(".state")?.textContent === "Live"`),
    );

  await step("join", async () => {
    const t = Date.now();
    const s = await joinByLink(D, GUEST);
    const me = room(s).group.people.find((p) => p.role === room(s).role);
    check(me.access === "member", "joined as " + me.access);
    check((await people()).includes(GUEST), "the host doesn't see the guest");
    await delay(2000);
    await D.shot("joined");
    await D.evaluate("selectaCapture()");
    const heard = (await D.evaluate("selectaSounds")).find((x) => x.on);
    return { link_to_sound_ms: Math.round(heard.at - t), role: room(s).role };
  });

  check(!failed.length, "no guest in the room");

  await step("watch", () =>
    checkWatch({ origin, run, check, waitFor, hostLog, say, other }),
  );

  await step("point", async () => {
    const target =
      [..."a.fader"].reduce(
        (n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619),
        2166136261,
      ) >>> 0;
    const move = (x, y) =>
      D.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    const [x, y] = await D.evaluate(`(() => {
      const r = document.querySelector('[data-midi="a.fader"]').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 4];
    })()`);
    const seen = hostLine(
      new RegExp(`^POINTER ${target} \\d+ \\d+ false ${GUEST}$`),
    );
    await move(x, y);
    const at = (await seen).split(" ").slice(2, 4).map(Number);
    check(
      Math.abs(at[0] - 500) < 50 && Math.abs(at[1] - 250) < 20,
      "the host sees the guest at " + at,
    );
    await online(D);
    await say("pointer " + target);
    await waitFor(
      "the host's cursor over the fader",
      () =>
        D.evaluate(`(() => {
      const arrow = document.querySelector('.friendPointer:not([hidden])[data-peer="dj-1"]');
      if (!arrow) return false;
      const r = document.querySelector('[data-midi="a.fader"]').getBoundingClientRect();
      const a = arrow.getBoundingClientRect();
      return Math.abs(a.left - r.left - r.width * 0.225) < 3 && Math.abs(a.top - r.top - r.height * 0.43) < 3;
    })()`),
      4000,
    );
    const cleared = hostLine(/^POINTER CLEAR$/, 3500);
    await move(-5, 100);
    await cleared;
    const visible = '.friendPointer:not([hidden])[data-peer="dj-1"]';
    const myPointer = /^POINTER \d+ \d+ \d+ (?:true|false) /;
    const toggle = async (id) => {
      const selector = '[data-id="' + id + '"]';
      // Closed popovers stay mounted. A zero-sized box would put a real
      // click on the backdrop, which dismisses the entire room dialog.
      await waitFor(id, () =>
        D.evaluate(`(() => {
          const el=document.querySelector('${selector}');
          if(!el || el.disabled || !el.offsetWidth) return false;
          const r=el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        })()`),
      );
      await d.click(selector);
    };
    const cursorPolicy = (enabled) =>
      d.until(
        "the host's cursor setting",
        (s) => room(s)?.group?.settings?.cursors === enabled,
      );
    await toggle("room");
    await toggle("room-pointers");
    check(
      !(await sees(D, "[data-id=room-allow-cursors]")),
      "A guest can change the room setting",
    );
    await toggle("show-room-cursors");
    await toggle("room-pointers");
    await toggle("back-decks");
    const sharing = hostLine(new RegExp("^POINTER " + target + " "));
    await move(x, y);
    await sharing;
    await say("pointer " + target);
    await d.until(
      "a hidden host pointer",
      (s) => room(s).group.pointers?.length > 0,
    );
    check(!(await sees(D, visible)), "Hiding cursors left the host visible");
    await toggle("room");
    await toggle("room-pointers");
    const leave = hostLine(/^POINTER CLEAR$/, 3500);
    await toggle("share-my-cursor");
    await leave;
    const privateFrom = hostLog.length;
    await toggle("show-room-cursors");
    await toggle("room-pointers");
    await toggle("back-decks");
    await move(x, y);
    await say("pointer " + target);
    await waitFor("a host cursor while mine is private", () =>
      sees(D, visible),
    );
    await say("cursors off");
    await cursorPolicy(false);
    await waitFor(
      "room cursors to clear",
      async () => !(await sees(D, visible)),
    );
    await say("cursors on");
    await cursorPolicy(true);
    await move(x + 3, y + 1);
    await say("pointer " + target);
    await waitFor("cursors to resume", () => sees(D, visible));
    await delay(650);
    check(
      !hostLog.slice(privateFrom).some((l) => myPointer.test(l)),
      "The host received a private gesture",
    );
    await toggle("room");
    await toggle("room-pointers");
    await toggle("share-my-cursor");
    await toggle("room-pointers");
    await toggle("back-decks");
    const resumed = hostLine(new RegExp("^POINTER " + target + " "));
    await move(x, y);
    await resumed;
  });

  let bStart = 0;
  await step("load", async () => {
    await addFile(D);
    await waitFor(
      "the track's tempo",
      async () => (await d.read("library")).songs[0].has_grid,
      120000,
    );
    const row = `[data-track="${idB}"]`;
    await waitFor("its row", () => sees(D, row));
    await d.click(row, "right");
    await waitFor("the menu", () => sees(D, '[data-load="1"]:enabled'));
    await D.shot("load");
    // Measure the first visible result separately from room readiness. Both
    // lanes should keep the first picture while more pages are received.
    await D.evaluate(`(() => {
      window.loadTiming = { gaps: 0, changes:[] };
      const stats=window.loadTiming;
      const id=${JSON.stringify(idB)};
      let begin=performance.now(), last;
      document.addEventListener("click",()=>begin=performance.now(),{once:true,capture:true});
      function observe(){
        const elapsed=Math.round(performance.now()-begin);
        const waves=[...document.querySelectorAll('.wave[data-loaded-id="'+id+'"]')];
        const state=waves.map(w=>[w.dataset.point,w.dataset.bins??"-",w.classList.contains("loaded"),!!w.dataset.preparing].join("/")).join(" ");
        if(last!==state && stats.changes.length<20){
          last=state;
          const entry={elapsed,state};
          stats.changes.push(entry);
          selectaRead("request",{req:{cmd:"snapshot"}}).then(s=>{
            const group=s.room?.group?.decks[1];
            Object.assign(entry,{length:s.view.board.decks[1].length,frames:group?.frames,waiting:group?.waiting,pages:group?.pages});
          });
        }
        if(waves.length){
          stats.selected_ms??=elapsed;
          if(waves.every(w=>+w.dataset.bins>0)) stats.waveform_ms??=elapsed;
          else if(stats.waveform_ms!=null)stats.gaps++;
          if(document.querySelector('[data-id=play1]:enabled')) stats.play_enabled_ms??=elapsed;
        }
        if(!stats.done && elapsed<60000)requestAnimationFrame(observe);
      }
      requestAnimationFrame(observe);
      return true;
    })()`);
    await d.click('[data-load="1"]');
    await d.until(
      "B ready",
      (s) =>
        deck(s, 1).id === idB &&
        deck(s, 1).length > 0 &&
        !room(s).group.decks[1]?.waiting,
      60000,
    );
    await waitFor("first waveform and Play", () =>
      D.evaluate(
        "loadTiming.waveform_ms!=null && loadTiming.play_enabled_ms!=null",
      ),
    );
    const timing = await D.evaluate(`(() => {
      loadTiming.done=true;
      return loadTiming;
    })()`);
    await waitFor("B synced", async () => {
      if (deck(await online(D), 1).sync) return true;
      await d.click('[data-midi="b.sync"]');
      await delay(1000);
    });
    await press(D, 1, "fader", 1, false);
    await play(D, 1);
    bStart = events.find((e) => e.side === 1 && e.op === "play").at;
    await delay(1500);
    await D.shot("playing-over-A");
    check(
      timing.gaps === 0,
      "The loaded waveform disappeared " + JSON.stringify(timing),
    );
    return timing;
  });

  const L = other.page;
  await step("listen", () => listen(L, collector));

  await step("messages", async () => {
    const target =
      [..."a.fader"].reduce(
        (n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619),
        2166136261,
      ) >>> 0;
    const choose = async (id) => {
      const selector = '[data-id="' + id + '"]';
      await waitFor(id, () => sees(D, selector));
      await d.click(selector);
    };
    const from = hostLog.length;
    const roster = room(await online(D));
    const me = roster.role;
    const owner = roster.group.people.find((p) => p.access === "owner");
    await choose("room");
    const other = '[data-manage="' + owner.role + '"]';
    await waitFor("host actions", () => sees(D, other));
    await d.click(other);
    await choose("room-nickname");
    await D.call("Input.insertText", { text: "Local partner" });
    await choose("nickname-save");
    const self = '[data-manage="' + me + '"]';
    await waitFor("own color button", () => sees(D, self));
    await d.click(self);
    await d.click('.roomIdentity button[aria-label="Rose"]');
    await d.until("color in the roster", (s) =>
      room(s).group.people.some(
        (p) => p.role === me && p.color?.join() === "255,115,141",
      ),
    );
    await choose("back-decks");
    await say("color");
    await d.click(".deck.a .trackInfo h2", "right");
    await choose("react-hands");
    await hostLine(/^DECK_REACTION 0 Hands Web DJ$/, 10000, from);
    await d.click(".deck.a .trackInfo h2", "right");
    await choose("react-cut");
    await hostLine(/^CUT 0 Web DJ$/, 10000, from);
    await say("cheer 1");
    await waitFor("host cheer", () =>
      D.evaluate(
        'document.querySelector(".deckCheer")?.textContent.includes("Deck 2")',
      ),
    );
    await say("note " + target);
    await waitFor("host message", () =>
      D.evaluate(
        'document.querySelector(".notePin")?.textContent.includes("Here on the fader")',
      ),
    );
    await D.shot("dj-messages");
    check(
      await D.evaluate(
        'document.querySelector(".notePin strong")?.textContent==="Local partner"',
      ),
      "Host message lost its local nickname",
    );
    const names = await people();
    check(
      names.includes(owner.name) && !names.includes("Local partner"),
      "A private nickname changed the host roster",
    );
    check(
      await D.evaluate(
        'document.querySelector(".notePin")?.style.getPropertyValue("--tone").trim()==="#33cc77"',
      ),
      "Message lost the host color",
    );
    // Chat starts beside the library and shows no banner there.
    await choose("chat-menu");
    await say("chat");
    await waitFor("DJ chat banner", () =>
      D.evaluate(
        'document.querySelector(".chatNotice")?.textContent.includes("Ready for the next track?")',
      ),
    );
    await choose("reactions-menu");
    await choose("chat-options");
    await choose("chat-library-right");
    await waitFor("docked chat", () => sees(D, ".chatDock .djChat"));
    await choose("dj-chat");
    await D.call("Input.insertText", { text: "All set 👍🏿" });
    await choose("dj-chat-send");
    await hostLine(/^CHAT Web DJ 10$/, 10000, from);
    await waitFor("DJ chat echo", () =>
      D.evaluate(
        'document.querySelector(".djLog")?.textContent.includes("All set 👍🏿")',
      ),
    );
    await D.shot("dj-chat");
    await choose("chat-menu");
    await delay(2200);
    const spot = await d.hover('[data-midi="a.fader"]');
    for (const [type, buttons] of [
      ["mousePressed", 1],
      ["mouseReleased", 0],
    ])
      await D.call("Input.dispatchMouseEvent", {
        type,
        x: spot.x,
        y: spot.y,
        button: "left",
        buttons,
        clickCount: 1,
        modifiers: 1,
      });
    await waitFor("a ping", () =>
      D.evaluate('!!document.querySelector(".pingPin")'),
    );
    for (const type of ["mousePressed", "mouseReleased"]) {
      // Held still. A short click is a ping.
      if (type === "mouseReleased") await delay(500);
      await D.call("Input.dispatchMouseEvent", {
        type,
        x: spot.x,
        y: spot.y,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
        modifiers: 1,
      });
    }
    await waitFor("a place for a message", () =>
      D.evaluate('document.activeElement?.dataset.id==="annotation-text"'),
    );
    await D.call("Input.insertText", { text: "Bring this up" });
    await choose("annotation-send");
    await hostLine(new RegExp("^NOTE " + target + " Web DJ$"), 10000, from);
    await d.until("browser note echoed", (s) =>
      room(s).group.annotations?.some(
        (m) => m.role === me && m.message.kind === "note",
      ),
    );
    const ownNote = (await online(D)).room.group.annotations.find(
      (m) => m.role === me && m.message.kind === "note",
    );
    await say("dismiss " + ownNote.id);
    await d.until(
      "host dismissed the other DJ's note",
      (s) => !room(s).group.annotations?.some((m) => m.id === ownNote.id),
    );
    const { x, y } = await d.hover('[data-midi="a.play"]');
    const mark = async (modifiers) => {
      for (const [type, dx, dy] of [
        ["mousePressed", 0, 0],
        ["mouseMoved", 20, -15],
        ["mouseReleased", 40, 0],
      ]) {
        await D.call("Input.dispatchMouseEvent", {
          type,
          x: x + dx,
          y: y + dy,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
          modifiers: type === "mousePressed" ? modifiers : 0,
        });
      }
    };
    await mark(1);
    await hostLine(
      /^DRAWING \d+ Web DJ Some\(\[255, 115, 141\]\)$/,
      10000,
      from,
    );
    await waitFor("own stroke echo", () => sees(D, ".sharedInk"));
    await mark(9);
    await hostLine(/^PINS 1$/, 10000, from);
    await say("pin");
    await hostLine(/^PINS 2$/, 10000, from);
    await waitFor("both pinned strokes", () =>
      D.evaluate('document.querySelectorAll(".pinnedInk").length===2'),
    );
    await waitFor("messages expire", async () => {
      const s = await online(D);
      return (
        room(s).group.annotations?.every((m) => m.message.pinned) &&
        !(await D.evaluate(
          '!!document.querySelector(".roomPin:not(.pinnedInk)")',
        ))
      );
    });
    check(
      await D.evaluate('document.querySelectorAll(".pinnedInk").length===2'),
      "A pinned stroke expired with the messages",
    );
    const clearing = hostLog.length;
    await choose("reactions-menu");
    await choose("manage-drawings");
    check(
      await D.evaluate(
        'document.querySelectorAll(".inkRow button").length===1 && document.querySelector(\'[data-id="clear-drawings"]\').disabled',
      ),
      "A guest could change the host's pin",
    );
    await choose("unpin-annotation");
    await hostLine(/^PINS 1$/, 10000, clearing);
    await waitFor("own drawing unpinned", () =>
      sees(D, '.inkRow [data-id="dismiss-annotation"]'),
    );
    await d.click('.inkRow [data-id="dismiss-annotation"]');
    await d.until("only host drawing remains", (s) => {
      const pins = room(s).group.annotations;
      return pins?.length === 1 && pins[0].role === owner.role;
    });
    const hostPin = room(await online(D)).group.annotations[0].id;
    await say("clear-pins");
    await say("unpin " + hostPin);
    await hostLine(/^PINS 0$/, 10000, clearing);
    await waitFor("a guest may now dismiss the host's drawing", () =>
      sees(D, '.inkRow [data-id="dismiss-annotation"]'),
    );
    await d.click('.inkRow [data-id="dismiss-annotation"]');
    await waitFor("drawing layer cleared", () =>
      D.evaluate('!document.querySelector(".sharedInk")'),
    );
    await choose("reactions-menu");
    const s = await online(D);
    check(room(s).group.chat?.length === 2, "Clearing drawings lost DJ chat");
    check(
      deck(s, 0).playing && deck(s, 1).playing,
      "message interrupted playback",
    );
  });

  const scenario = {
    step,
    check,
    waitFor,
    results,
    run,
    pages: { D, d, L, other, sees, snapshot, online, room, deck },
    desktop: { say, ask, hostLine, hostLog, events, people },
    actions: {
      control,
      press,
      loadB,
      playB,
      play,
      joinByLink,
      listen,
      live,
      addFile,
    },
    tracks: { RATE, BEAT, BAR, idA, idB, idJ, sharedId },
  };
  await checkMix(scenario, { minutes, site, music });
  await checkGuests(scenario, { origin, bStart, GUEST, SECOND });

  results.console = edge.logs.slice(0, 60);
  results.console_others = other.logs.slice(0, 60);
  results.host_log = hostLog.slice(-60);
} finally {
  edge?.close();
  other?.close();
  host?.kill();
  server.close();
  stopRelay();
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results.steps, null, 2));
if (failed.length) {
  console.error(
    `${failed.length} steps failed: ${failed.join(", ")}. See ${join(run, "result.json")}`,
  );
  process.exit(1);
}
console.log("Room check passed: " + run);
