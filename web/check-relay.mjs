// The browser listener through a local relay, end to end. A headless host
// lists a public room on `wrangler dev` (as Tests/room-directory.mjs does);
// headless Edge or Chrome loads the built site, finds the room in the public
// list, joins anonymously, plays, reacts and asks to play with a name, joins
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
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { browser, collector, compare, serve } from "./cdp.mjs";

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
const origin = deployed ?? `http://127.0.0.1:${server.address().port}`;
const health = deployed
  ? "https://selecta-rooms.basicbit.net/health"
  : `http://${relay}/health`;

// Only the process tree started here is ever stopped.
const wrangler = deployed
  ? null
  : spawn(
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
        "--persist-to",
        join(run, "relay-state"),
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
const stopRelay = () => {
  if (!wrangler) return;
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(wrangler.pid), "/t", "/f"], {
      stdio: "ignore",
    });
  else wrangler.kill();
};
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
  const state = (p) =>
    p.evaluate("document.querySelector('.state')?.textContent ?? ''");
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
      const hash = await A.evaluate(
        `document.querySelector('li[data-room="Web check"] a[href*="#listen="]').hash`,
      );
      if (!/^#listen=[A-Z0-9]{6}$/.test(hash))
        throw Error("Invalid spectator link");
      await load(A, hash);
      await until(
        A,
        "!!document.querySelector('.start') && !document.querySelector('input')",
      );
      await click(A, ".start");
      await live(A, 30000);
      await click(A, ".room header button");
      await until(A, "!!document.querySelector('.home')");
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
  await step("react asks for a name, rejoins and sends it", async () => {
    await click(A, "[data-id=react-fire]");
    await until(A, "!!document.querySelector('dialog.nameGate[open]')");
    await delay(300);
    await A.shot("03-name-gate");
    const before = (await silences(A)).length;
    await A.evaluate("document.querySelector('.welcomeName').focus(); true");
    await A.call("Input.insertText", { text: "Ana" });
    const t = Date.now();
    const from = hostLog.length;
    await click(A, "dialog.nameGate button[type=submit]");
    const line = await hostLine(/^REACTED Fire Ana$/, 20000, from);
    const reacted_ms = Date.now() - t;
    await delay(250);
    await A.shot("04-reacted");
    await delay(3000);
    await A.shot("04b-bubble-gone");
    await until(A, `silences.length > ${before}`, 10000).catch(() => null);
    const gap = (await silences(A)).slice(before);
    return {
      host: line,
      reacted_ms,
      rejoin_silent_ms: gap.map((s) => Math.round(s.ms)),
    };
  });
  let declinedAt = 0;
  await step("request to play waits, then the host says not now", async () => {
    await live(A, 30000);
    const from = hostLog.length;
    await click(A, "[data-id=request-play]");
    await hostLine(/^REQUEST Ana$/, 20000, from);
    await until(A, has("Waiting for the host"));
    await A.shot("05-request-waiting");
    say("decline");
    await until(A, has("The host said not now"));
    declinedAt = Date.now();
    await A.shot("06-request-declined");
  });
  await step("asking again at once explains the wait", async () => {
    await click(A, "[data-id=request-play]");
    await until(A, has("Please wait a minute"));
    await A.shot("07-request-cooldown");
  });
  await step("reactions off hides the picker", async () => {
    say("reactions off");
    await until(A, has("The host turned reactions off."));
    await A.shot("08-reactions-off");
    say("reactions on");
    await until(A, "!!document.querySelector('[data-id=react-fire]')");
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
    await until(A, has("Connection lost. Reconnecting"), 2000);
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
  stopRelay();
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
