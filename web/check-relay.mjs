// The browser listener through a local relay, end to end. A headless host
// lists a public room on `wrangler dev` (as Tests/room-directory.mjs does);
// headless Edge or Chrome loads the built site, finds the room in the public
// list, plays and reacts anonymously, adds a name to ask to play, joins
// a private room by code, meets a full room and an outdated page, measures
// join gaps on a long set with and without skipping ahead, and sees the
// room end. Needs network once for `npx wrangler`. Nothing is deployed.
//
//   node web/check-relay.mjs [seconds=300] [long-join-at=200]
//
// With SELECTA_SITE=https://selecta.basicbit.net it checks the deployed site
// and the live relay instead: nothing is built or served, no local relay is
// started, and the room is listed publicly on the live relay while it runs.
//
// Writes work/web-relay/<run>/: result.json and a screenshot per state.
import { startLocalRelay } from "./check-local-relay.mjs";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { browser, collector, compare, serve } from "./cdp.mjs";
import { controlId } from "../src/room-link.ts";

const root = join(import.meta.dirname, "..");
const seconds = Number(process.argv[2] ?? 300);
const longAt = Number(process.argv[3] ?? 200);
const relayPort = Number(process.env.SELECTA_TEST_RELAY_PORT ?? 8799);
const relay = `127.0.0.1:${relayPort}`;
const run = join(
  root,
  "work",
  "web-relay",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
mkdirSync(run, { recursive: true });
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const site = join(run, "site");
const must = (r) => r.status === 0 || process.exit(r.status ?? 1);
const deployed = process.env.SELECTA_SITE?.replace(/\/$/, "");

if (!deployed)
  must(
    spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "build.mjs"),
        "--outDir",
        site,
        "--emptyOutDir",
      ],
      { stdio: "inherit", env: { ...process.env, VITE_SELECTA_RELAY: relay } },
    ),
  );
must(
  spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "-p",
      "selecta-web",
      "--example",
      "web-host",
    ],
    { cwd: root, stdio: "inherit" },
  ),
);
const server = deployed ? null : await serve(site);
const origin = deployed || `http://127.0.0.1:${server.address().port}`;
const health = deployed
  ? "https://selecta-rooms.basicbit.net/health"
  : `http://${relay}/health`;

const stopRelay = deployed
  ? null
  : startLocalRelay({ port: relayPort, origin, run });

const results = { seconds, long_join_at: longAt, steps: [] };
let host;
let edge;
try {
  const started = Date.now();
  for (;;) {
    try {
      if ((await fetch(health)).ok) break;
    } catch {
      // Still starting.
    }
    if (Date.now() - started > 120000)
      throw Error("The local relay did not start");
    await delay(500);
  }

  host = spawn(
    join(target, "release/examples/web-host.exe"),
    [run, String(seconds), "relay", "Web check"],
    {
      stdio: ["pipe", "pipe", "inherit"],
      env: deployed
        ? { ...process.env, SELECTA_ROOMS_LOCAL: "" }
        : { ...process.env, SELECTA_ROOMS_LOCAL: relay },
    },
  );
  const born = Date.now();
  const hostLog = [];
  const waiters = new Set();
  createInterface({ input: host.stdout }).on("line", (line) => {
    hostLog.push({ at_s: (Date.now() - born) / 1000, line });
    waiters.forEach((w) => w());
  });
  // Lines from `from` on (by default, from now).
  const hostLine = (re, ms = 20000, from = hostLog.length) =>
    new Promise((ok, fail) => {
      const t = setTimeout(() => {
        waiters.delete(check);
        fail(Error("Host never said " + re));
      }, ms);
      const check = () => {
        const hit = hostLog.slice(from).find((l) => re.test(l.line));
        if (!hit) return;
        clearTimeout(t);
        waiters.delete(check);
        ok(hit.line);
      };
      waiters.add(check);
      check();
    });
  const say = (command) => host.stdin.write(command + "\n");
  const code = (await hostLine(/^INVITE /, 60000)).slice(7);
  const hostDone = hostLine(/^DONE$/, (seconds + 60) * 1000);
  const hostAge = () => (Date.now() - born) / 1000;

  edge = await browser(
    join(run, "browser"),
    run,
    deployed ? ["--mute-audio"] : [],
  );
  const A = edge.page;
  const until = async (p, expr, ms = 20000) => {
    const t = Date.now();
    for (;;) {
      if (await p.evaluate(expr)) return Date.now() - t;
      if (Date.now() - t > ms) throw Error("Timed out waiting for " + expr);
      await delay(25);
    }
  };
  const live = (p, ms) =>
    until(p, "document.querySelector('.state')?.textContent === 'Live'", ms);
  const has = (text) =>
    `document.body.innerText.includes(${JSON.stringify(text)})`;
  const click = (p, selector) =>
    p.evaluate(
      `document.querySelector(${JSON.stringify(selector)}).click(); true`,
    );
  const step = async (name, f) => {
    const t = Date.now();
    try {
      const value = await f();
      results.steps.push({
        name,
        ok: true,
        ms: Date.now() - t,
        ...(value ?? {}),
      });
    } catch (e) {
      results.steps.push({ name, ok: false, error: String(e?.message ?? e) });
      console.error(name + ": " + (e?.message ?? e));
    }
  };
  const load = async (p, hash = "#check") => {
    await p.call("Page.navigate", { url: `${origin}/?${Date.now()}${hash}` });
    await until(
      p,
      "document.readyState === 'complete' && !!document.querySelector('main')",
    );
    await p.evaluate(collector);
  };
  const byCode = async (p) => {
    await p.evaluate(`document.querySelector('.headline').focus(); true`);
    await p.call("Input.insertText", { text: code });
    await click(p, "form button");
    await until(p, "!!document.querySelector('.start')");
    await click(p, ".start");
  };
  const fromList = async (p) => {
    await until(
      p,
      `!!document.querySelector('li[data-room="Web check"] button')`,
    );
    await click(p, 'li[data-room="Web check"] button');
    await until(p, "!!document.querySelector('.start')");
    await click(p, ".start");
  };
  // The first silent stretch is the join; later ones are rejoins.
  const silences = (p) => p.evaluate("silences");
  const drop = async (p) => {
    const before = (await silences(p)).length;
    await p.evaluate("window.selectaDrop(); true");
    const back = await live(p, 30000);
    await until(p, `silences.length > ${before}`, 30000);
    const gap = (await silences(p)).slice(before);
    return { live_again_ms: back, silent_ms: gap.map((s) => Math.round(s.ms)) };
  };

  await step("public list shows the room", async () => {
    await load(A);
    await until(A, `!!document.querySelector('li[data-room="Web check"]')`);
    await A.shot("01-home-public-list");
  });
  await step(
    "a public link opens anonymous listening without a DJ code",
    async () => {
      const link = await A.evaluate(
        `document.querySelector('li[data-room="Web check"] a[aria-label^="Listener link"]').href`,
      );
      const short = new URL(link).pathname.slice(3);
      if (!/^[A-Z0-9]{6}$/.test(short) || link !== origin + "/l/" + short)
        throw Error("Invalid spectator link");
      await A.call("Page.navigate", { url: link });
      await until(
        A,
        "document.querySelector('.room .start')?.textContent === 'Start listening'",
      );
      await click(A, ".start");
      await live(A, 30000);
      const inline = async (open) => {
        await until(
          A,
          `document.querySelector('[data-id=track-details]')?.ariaExpanded === "${open}"`,
        );
        await A.evaluate(
          "window.keptPlayer = document.querySelector('.listenWaves'); true",
        );
        await click(A, "[data-id=track-details]");
        await until(
          A,
          `document.querySelector('[data-id=track-details]')?.ariaExpanded === "${!open}"`,
        );
        if (
          !(await A.evaluate(
            "!!keptPlayer && keptPlayer === document.querySelector('.listenWaves') && !document.querySelector('dialog[open]')",
          ))
        )
          throw Error("Track details interrupted anonymous playback");
      };
      await inline(false);
      const checkbox = ".showDjCursors input";
      const pointer = '!!document.querySelector(".spectatorCursors .pressed")';
      await until(
        A,
        "!!document.querySelector('.showDjCursors input')?.checked",
      );
      say("pointer " + controlId("a.play"));
      await until(A, pointer);
      await click(A, checkbox);
      await until(A, "!(" + pointer + ")");
      say("cursors off");
      await until(A, "!document.querySelector('.showDjCursors')");
      say("cursors on");
      await until(
        A,
        "document.querySelector('.showDjCursors input')?.checked === false",
      );
      await click(A, checkbox);
      if (await A.evaluate(pointer))
        throw Error("The guest saw a stale cursor after a room reset");
      say("pointer " + controlId("mixer"));
      await until(A, pointer);
      await live(A);
      await A.shot("listener-track-details");
      await click(A, ".room header button");
      await until(A, "!!document.querySelector('.home')");
      await A.call("Page.navigate", { url: origin + "/d/" + short });
      await until(A, "!!document.querySelector('.room .start')");
      await click(A, ".start");
      await live(A, 30000);
      await inline(true);
      await click(A, ".room header button");
      await until(A, "!!document.querySelector('.home')");
      // Older listening links open the decks as well.
      await A.call("Page.navigate", { url: origin + "/#listen=" + short });
      await until(A, "location.pathname === '/app'");
      await load(A);
    },
  );
  await step("join the public room anonymously", async () => {
    await fromList(A);
    const ms = await live(A, 30000);
    await until(A, "silences.length > 0");
    const [join] = await silences(A);
    const listeners = await hostLine(/^LISTENERS 1$/, 10000, 0).catch(
      () => null,
    );
    await delay(1500);
    await A.shot("02-listening-anonymous");
    return {
      live_ms: ms,
      first_silence_ms: Math.round(join.ms),
      history_s: hostAge(),
      host: listeners,
    };
  });
  await step(
    "radio volume starts at unity and remembers boosts after mute",
    async () => {
      const slider = 'document.querySelector(".volume input")';
      const level = (value, pct) =>
        until(
          A,
          `(() => {
      const el = ${slider};
      return el.min === "0" && el.max === "2" && el.valueAsNumber === ${value} &&
        el.getAttribute("aria-valuetext") === "${value * 100}%" &&
        el.style.getPropertyValue("--pct") === "${pct}%";
    })()`,
        );
      await level(1, 50);
      await A.evaluate(`${slider}.focus(); true`);
      const key = async (key, windowsVirtualKeyCode) => {
        for (const type of ["keyDown", "keyUp"])
          await A.call("Input.dispatchKeyEvent", {
            type,
            key,
            windowsVirtualKeyCode,
          });
      };
      await key("End", 35);
      await level(2, 100);
      await click(A, ".volume .speaker");
      await level(0, 0);
      await click(A, ".volume .speaker");
      await level(2, 100);
      await A.evaluate(`(() => {
      const el = ${slider};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el,"1");
      el.dispatchEvent(new Event("input", {bubbles:true}));
      return true;
    })()`);
      await level(1, 50);
    },
  );
  await step("anonymous reactions stay on the same connection", async () => {
    const from = hostLog.length;
    const t = Date.now();
    await click(A, "[data-id=listen-react]");
    await until(
      A,
      "!!document.querySelector('.listenerPicker:popover-open [data-id=react-fire]')",
    );
    await click(A, "[data-id=react-fire]");
    await until(A, "!document.querySelector('.listenerPicker:popover-open')");
    const line = await hostLine(/^REACTED Fire\s*$/, 20000, from);
    const reacted_ms = Date.now() - t;
    if (await A.evaluate("!!document.querySelector('dialog.nameGate[open]')"))
      throw Error("Reacting prompted for a name");
    await delay(250);
    await A.shot("03-reacted");
    await delay(3000);
    await A.shot("03b-bubble-gone");
    if (!deployed) {
      const beforeDeck = hostLog.length;
      if (
        !(await A.evaluate(
          "!!document.querySelector('[data-id=react-deck-0]')",
        ))
      )
        await click(A, "[data-id=track-details]");
      await until(A, "!!document.querySelector('[data-id=react-deck-0]')");
      await click(A, "[data-id=react-deck-0]");
      if (await A.evaluate("!!document.querySelector('.djMessages')"))
        throw Error("Listener has DJ message controls");
      await until(A, "!!document.querySelector('[data-id=react-heart]')");
      await click(A, "[data-id=react-heart]");
      await hostLine(/^DECK_REACTION 0 Heart\s*$/, 20000, beforeDeck);
      await until(
        A,
        "document.querySelector('.listenReactions').textContent.includes('1 ❤️')",
      );
    }
    return { host: line, reacted_ms };
  });
  let declinedAt = 0;
  await step(
    "request to play takes a name, then the host says not now",
    async () => {
      await live(A, 30000);
      const from = hostLog.length;
      await click(A, "[data-id=request-play]");
      await until(A, "!!document.querySelector('dialog.nameGate[open]')");
      await delay(300);
      await A.shot("04-name-gate");
      if (
        !(await A.evaluate(`(() => {
      const dialog = document.querySelector('dialog.nameGate');
      const button = dialog.querySelector('.modalDismiss');
      const d = dialog.getBoundingClientRect();
      const b = button.getBoundingClientRect();
      const x = button.querySelector("svg").getBoundingClientRect();
      return b.right <= d.right && b.top >= d.top && d.right - b.right < 12 &&
        Math.abs(x.left + x.width / 2 - b.left - b.width / 2) < 1 &&
        Math.abs(x.top + x.height / 2 - b.top - b.height / 2) < 1;
    })()`))
      )
        throw Error("Close icon is outside its button or misaligned");
      await click(A, "dialog.nameGate .modalDismiss");
      await until(A, "!document.querySelector('dialog.nameGate[open]')");
      await click(A, "[data-id=request-play]");
      await until(A, "!!document.querySelector('dialog.nameGate[open]')");
      await A.evaluate("document.querySelector('.welcomeName').focus(); true");
      await A.call("Input.insertText", { text: "Ana" });
      await click(A, "dialog.nameGate button[type=submit]");
      await hostLine(/^REQUEST Ana$/, 20000, from);
      await until(A, has("Waiting for the host"));
      await A.shot("05-request-waiting");
      say("decline");
      await until(A, has("The host said not now"));
      declinedAt = Date.now();
      await A.shot("06-request-declined");
    },
  );
  await step("asking again at once explains the wait", async () => {
    await click(A, "[data-id=request-play]");
    await until(A, has("Please wait before asking again"));
    await A.shot("07-request-cooldown");
  });
  await step("reactions off hides the picker", async () => {
    say("reactions off");
    await until(A, "!document.querySelector('[data-id=listen-react]')");
    await A.shot("08-reactions-off");
    say("reactions on");
    await until(A, "!!document.querySelector('[data-id=listen-react]')");
  });
  await step("join a private room by code in a second tab", async () => {
    const B = await edge.open();
    await load(B);
    await byCode(B);
    const ms = await live(B, 30000);
    await delay(1000);
    await B.shot("09-code-join");
    const count = await A.evaluate(
      "document.querySelector('[data-id=audience-count]')?.textContent",
    );
    await edge.closeTab(B);
    return { live_ms: ms, audience_seen_by_first_tab: count };
  });
  await step("an outdated page is told to reload", async () => {
    const C = await edge.open();
    await load(C, "");
    // Stand in for an older page: dial the lane without its format version.
    await C.evaluate(`{ const W = WebSocket;
      window.WebSocket = function (url) { return new W(String(url).replace("v=1&", "")); };
      window.WebSocket.OPEN = W.OPEN; true }`);
    await byCode(C);
    await until(C, has("This page is out of date"));
    await C.shot("10-outdated-page");
    await edge.closeTab(C);
  });
  await step("a full room says so", async () => {
    // The clock admits eight listeners. The first tab is one of them.
    const extra = [];
    try {
      for (let i = 0; i < 7; i++) {
        const p = await edge.open();
        extra.push(p);
        await load(p, "");
        await byCode(p);
        await live(p, 45000);
      }
      // A tab can reconnect while the other seven are loading.
      await until(
        A,
        "document.querySelector('[data-id=audience-count]')?.textContent==='8 listening'",
        30000,
      );
      const late = await edge.open();
      extra.push(late);
      await load(late, "");
      await byCode(late);
      await until(late, has("This room is full right now"), 30000);
      await late.shot("11-room-full");
    } finally {
      for (const p of extra) await edge.closeTab(p);
    }
  });
  await step("connection lost reconnects on its own", async () => {
    await A.evaluate("window.selectaDrop(); true");
    await until(
      A,
      "document.querySelector('.state')?.textContent === 'Connection lost. Reconnecting'",
      2000,
    );
    await A.shot("12-connection-lost");
    await live(A, 30000);
  });
  await step("accepted: the listener becomes a DJ in this tab", async () => {
    const wait = 61000 - (Date.now() - declinedAt);
    if (wait > 0) await delay(wait);
    await live(A, 30000);
    const from = hostLog.length;
    await click(A, "[data-id=request-play]");
    await hostLine(/^REQUEST Ana$/, 20000, from);
    say("accept");
    await until(
      A,
      "typeof selectaRead === 'function' && !!document.querySelector('#root [data-id=room]')",
      60000,
    );
    await A.shot("13-request-accepted");
  });

  // Join gaps on a long set: replaying everything versus skipping ahead.
  const measure = async (hash) => {
    await load(A, hash);
    await fromList(A);
    const ms = await live(A, 120000);
    await until(A, "silences.length > 0");
    const [join] = await silences(A);
    await delay(5000);
    const rejoin = await drop(A);
    return {
      history_s: hostAge(),
      live_ms: ms,
      join_silent_ms: Math.round(join.ms),
      rejoin,
    };
  };
  await delay(Math.max(0, (longAt - hostAge()) * 1000));
  await step("long set, replay everything (before)", () =>
    measure("#check&replay-all"),
  );
  await step("long set, skip ahead (after)", () => measure("#check"));
  await A.shot("14-listening-long-set");

  await step("the room ends", async () => {
    await hostDone;
    await until(A, has("The room has ended."), 60000);
    await A.shot("15-room-ended");
  });
  const proofs = await A.evaluate("collected");
  const hostProofs = JSON.parse(readFileSync(join(run, "host.json"), "utf8"));
  const { rows, ...audio } = compare(hostProofs, proofs);
  results.audio = audio;
  results.host = hostLog;
  results.console = edge.logs.slice(0, 40);
  writeFileSync(join(run, "rows.json"), JSON.stringify(rows, null, 2));
} finally {
  edge?.close();
  host?.kill();
  server?.close();
  stopRelay?.();
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify({ ...results, host: undefined }, null, 2));
const failed = results.steps.filter((s) => !s.ok);
if (failed.length) {
  console.error(
    `${failed.length} steps failed. See ${join(run, "result.json")}`,
  );
  process.exit(1);
}
console.log("Relay check passed: " + run);
