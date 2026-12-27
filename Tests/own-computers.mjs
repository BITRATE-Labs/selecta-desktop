// Two copies of Selecta for Windows, linked as one owner's two computers over
// a local relay. Everything Studio sends or hears passes a line of 2.7 MB/s
// with 77 ms there and back. Measures the time from a double click to sound,
// a jump far ahead, Studio killed while its track plays, a damaged copy and a
// lost network, and compares the recorded sound with the original's, sample by
// sample.
//
// Needs a release build of Selecta.exe, FFmpeg and `npx wrangler` (network
// once). Nothing is deployed and the installed Selecta is never touched.
// Run: node Tests/own-computers.mjs path/to/Selecta.exe [part]
// A part is `click` (only the time to sound, also for an older build),
// `load`, `sound` or `offline`. Writes work/own-computers/<run>/.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { labPage, waitForRelay } from "./lab-page.mjs";

const RATE = 2.7e6;
const TRIP = 77;
const [exe, part] = process.argv.slice(2);
const wants = (name) => !part || part === name;
const run = resolve(
  "work/own-computers",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
const app = join(run, "app");
mkdirSync(app, { recursive: true });
copyFileSync(resolve(exe), join(app, "Selecta.exe"));

const children = [];
const relayFolder = mkdtempSync(join(tmpdir(), "selecta-relay-"));
const kill = (pid) =>
  spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
process.once("exit", () => {
  for (const child of children) if (child.exitCode === null) kill(child.pid);
  rmSync(relayFolder, { recursive: true, force: true, maxRetries: 9 });
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => process.exit(1));

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const probe = createServer();
const port = await listen(probe);
probe.close();
await once(probe, "close");
const config = join(relayFolder, "wrangler.jsonc");
writeFileSync(
  config,
  readFileSync("Rooms/wrangler.jsonc", "utf8")
    .replace('"worker.mjs"', JSON.stringify(resolve("Rooms/worker.mjs")))
    .replace('"limit": 10,', '"limit": 1000,'),
);
children.push(
  spawn(
    "npx",
    `--yes wrangler@4 dev --config ${JSON.stringify(config)} --ip 127.0.0.1 --port ${port} --local --var LOCAL_HTTP:1 --show-interactive-dev-session=false`.split(
      " ",
    ),
    {
      stdio: "ignore",
      // Its trace of every message holds up the relay for seconds.
      env: { ...process.env, X_LOCAL_OBSERVABILITY: "false" },
      shell: true,
      windowsHide: true,
    },
  ),
);
/** Studio's line. All its connections share it, each way by itself. */
const lines = { cut: false };
const line = createServer((near) => {
  const far = connect(port, "127.0.0.1");
  for (const s of [near, far]) {
    s.setNoDelay(true);
    s.on("error", () => {});
  }
  const pass = (from, to, way) => {
    // Late timers may swap places. The bytes must not.
    const queue = [];
    from.on("data", (data) => {
      const now = performance.now();
      lines[way] = Math.max(lines[way] ?? 0, now) + (data.length / RATE) * 1000;
      const at = lines[way] + TRIP / 2 - now;
      queue.push(data);
      setTimeout(() => {
        const next = queue.shift();
        if (!lines.cut && !to.destroyed) to.write(next);
      }, at);
    });
    // A lost network tells nobody.
    from.on("close", () =>
      setTimeout(() => !lines.cut && to.destroy(), TRIP / 2),
    );
  };
  pass(near, far, "up");
  pass(far, near, "down");
});
const slow = await listen(line);

const minutes = part === "click" ? 7 : 5;
function song(path, seed, codec) {
  const noise = (n) =>
    `anoisesrc=color=pink:amplitude=0.4:seed=${n}:sample_rate=44100:duration=${minutes * 60}`;
  const made = spawnSync(
    "ffmpeg",
    [
      ..."-v error -f lavfi -i".split(" "),
      noise(seed),
      ..."-f lavfi -i".split(" "),
      noise(seed + 1),
      ..."-filter_complex amerge=inputs=2 -ac 2".split(" "),
      ...codec.split(" "),
      path,
    ],
    { encoding: "utf8" },
  );
  assert.equal(made.status, 0, made.stderr);
}

async function open(name, relay) {
  const root = join(run, name);
  mkdirSync(join(root, "Input"), { recursive: true });
  rmSync(join(root, "WebView"), { recursive: true, force: true });
  const child = spawn(join(app, "Selecta.exe"), ["--lab", root, "computers"], {
    cwd: app,
    stdio: "ignore",
    env: {
      ...process.env,
      COMPUTERNAME: name,
      SELECTA_ROOMS_LOCAL: `127.0.0.1:${relay}`,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=0 --disable-gpu --mute-audio",
    },
  });
  children.push(child);
  const { call, evaluate: runScript } = await labPage({
    root,
    child,
    name,
    attempts: 600,
    interval: 200,
  });
  const evaluate = (expression) =>
    runScript(`(async()=>{const ask=(cmd,p={})=>window.__TAURI_INTERNALS__.invoke("request",{req:{cmd,...p}});
        const deck=async()=>(await ask("snapshot")).view.board.decks[0];
        const nap=ms=>new Promise(ok=>setTimeout(ok,ms));return ${expression}})()`);
  const send = (cmd, params = {}) =>
    evaluate(`ask(${JSON.stringify(cmd)},${JSON.stringify(params)})`);
  const until = async (what, expression, ms = 60000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await evaluate(expression);
      if (v) return v;
      if (Date.now() > end) {
        await shot("failed-" + name);
        throw Error(`${name}: ${what}`);
      }
      await delay(50);
    }
  };
  const shot = async (file) => {
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(run, file + ".png"), Buffer.from(data, "base64"));
  };
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await until("window", `!!document.querySelector(".deckNo")`);
  return { name, root, child, evaluate, send, until, shot };
}
const control = (op, value = 0) =>
  `(async()=>{const d=await deck();await ask("control",{change:{op:"${op}",side:0,value:${value},id:d.id,rev:d.rev}})})()`;
// A double click loads with the fader down.
const play = `(async()=>{await ${control("fader", 1)};await ${control("play")}})()`;
/** From a double click on its row to the first sound. */
const clickToSound = (title) => `(async()=>{
  const row=[...document.querySelectorAll(".song")].find(r=>r.textContent.includes("${title}"));
  const start=performance.now();
  row.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  while(!(await deck()).length)await nap(5);
  const ready=performance.now()-start;
  await ${play};
  while(!((await deck()).pos>0))await nap(5);
  return {ready:Math.round(ready)/1000,sound:Math.round(performance.now()-start)/1000}})()`;
/** Read the list again until a new track is in it. */
const listed = (title) =>
  `([...document.querySelectorAll(".song")].some(r=>r.textContent.includes("${title}"))||(document.querySelector('[data-id="computer-refresh"]').click(),false))`;
const eject = async (desk) => {
  if (await desk.evaluate(`(await deck()).playing`))
    await desk.evaluate(control("pause"));
  await desk.evaluate(control("unload"));
  await desk.until("an empty deck", `!(await deck()).length`);
};
/** The recorded sound from its first sample on. */
function recorded(desk) {
  const find = (folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.wav$/i.test(f.name))
      .map((f) => join(f.parentPath, f.name))
      .filter((f) => !/Input|Computer audio/.test(f));
  const files = find(desk.root);
  assert.equal(files.length, 1, "Recordings: " + files);
  const [file] = files;
  const b = readFileSync(file);
  const data = b.subarray(b.indexOf("data") + 8);
  const frame = b.readUInt16LE(b.indexOf("fmt ") + 20);
  let at = 0;
  while (at < data.length && !data[at]) at++;
  const sound = Buffer.from(data.subarray(at - (at % frame)));
  rmSync(file);
  return { sound, frame };
}

const results = { rate: RATE, trip: TRIP, minutes, tracks: {} };
try {
  await waitForRelay(port);
  const input = join(run, "Studio", "Input");
  mkdirSync(input, { recursive: true });
  const codecs = {
    wav: "-c:a pcm_s16le",
    flac: "-c:a flac",
    mp3: "-c:a libmp3lame -b:a 320k",
  };
  const songs = { Wave: "Wave.wav", Flac: "Flac.flac", Mpeg: "Mpeg.mp3" };
  Object.entries(songs).forEach(([title, file], i) =>
    song(
      join(input, file),
      10 * i + 1,
      `${codecs[file.split(".")[1]]} -metadata title=${title}`,
    ),
  );
  let studio = await open("Studio", slow);
  const laptop = await open("Laptop", port);
  await studio.send("import");
  await studio.until(
    "its music",
    `(await ask("library")).songs.filter(s=>["Wave","Flac","Mpeg"].includes(s.title)).length===3`,
    300000,
  );
  const act = (desk, action, more) =>
    desk.send("computers", { action, ...more });
  await act(studio, "offer");
  const { offer } = await act(studio, "view");
  const joined = act(laptop, "join", { job: "join", code: offer.code });
  await studio.until(
    "the question",
    `(await ask("computers",{action:"view"})).offer?.pairing.state==="asking"`,
  );
  await act(studio, "decide", { accept: true });
  await joined;
  await act(studio, "cancel_offer");
  // An older build reads its computers once, at the start.
  await laptop.evaluate("(location.reload(),true)");
  await delay(3000);
  await laptop.until("window", `!!document.querySelector(".deckNo")`);
  const browse = `(document.querySelector('[data-source^="pc:"]')?.click(),[...document.querySelectorAll(".song")].some(r=>r.textContent.includes("Wave")))`;
  await laptop.until("the other list", browse);
  const online = (yes) =>
    `(await ask("snapshot")).computers?.[0]?.online===${yes}`;

  for (const title of part && !/click|load/.test(part)
    ? []
    : Object.keys(songs)) {
    const r = (results.tracks[title] = await laptop.evaluate(
      clickToSound(title),
    ));
    console.log(title, r);
    if (part === "click") {
      await eject(laptop);
      continue;
    }
    await laptop.shot("playing-" + title);
    // Far ahead, where nothing has arrived.
    r.jump = await laptop.evaluate(`(async()=>{
      const d=await deck(),to=d.length*.8,start=performance.now();
      await ask("control",{change:{op:"seek",side:0,value:to,id:d.id,rev:d.rev}});
      let n,played=true;
      do{await nap(5);n=await deck();played&&=n.playing}
      while(n.pos<to&&performance.now()-start<10000);
      return {landed:n.pos>=to,seconds:Math.round(performance.now()-start)/1000,played}})()`);
    console.log(title, "jump", r.jump);
    assert.ok(r.jump.landed && r.jump.played, "The jump did not land");
    await laptop.evaluate(control("seek", 48000));
    const copying = Date.now();
    await laptop.until(
      "the whole copy",
      `!(await ask("snapshot")).room.arriving`,
      400000,
    );
    r.whole = (Date.now() - copying) / 1000;
    const { playing } = await laptop.evaluate(`deck()`);
    assert.ok(playing, "The deck stopped");
    const file = songs[title];
    const copies = join(laptop.root, "Computer audio");
    const copy = readdirSync(copies).find((f) => f.endsWith(file.slice(-4)));
    r.same = readFileSync(join(copies, copy)).equals(
      readFileSync(join(input, file)),
    );
    assert.ok(r.same, "Another file arrived");
    await eject(laptop);
  }
  if (wants("sound")) {
    // The same moves on both, recorded. Laptop hears the track arrive. Auto
    // gain looks at the mix every few seconds, whatever plays then.
    for (const desk of [studio, laptop]) await desk.evaluate(control("rider"));
    for (const [title, name] of [
      ["Sound", "Sound.mp3"],
      ["Wide", "Wide.wav"],
      ["Free", "Free.flac"],
    ]) {
      song(
        join(input, name),
        name.length * 77,
        `${codecs[name.split(".")[1]]} -metadata title=${title}`,
      );
      await studio.send("import");
      const id = await studio.until(
        "the new track",
        `(await ask("library")).songs.find(s=>s.title==="${title}")?.id`,
        120000,
      );
      await laptop.until("its row", listed(title));
      for (const desk of [studio, laptop])
        await desk.send("start", { replay: false, wav: true });
      await studio.evaluate(
        `(async()=>{const s=(await ask("library")).songs.find(s=>s.id==="${id}");
          await ask("control",{change:{op:"select",side:0,value:0,rev:0,id:s.id,marks:s.marks}});
          while(!(await deck()).length)await nap(20);await ${play}})()`,
      );
      await laptop.evaluate(clickToSound(title));
      await laptop.until(
        "the whole copy",
        `!(await ask("snapshot")).room.arriving`,
        400000,
      );
      await delay(4000);
      for (const desk of [studio, laptop]) {
        await desk.send("stop");
        await eject(desk);
      }
      const [a, b] = [recorded(studio), recorded(laptop)];
      const size = Math.min(a.sound.length, b.sound.length);
      const seconds = Math.floor(size / a.frame / 48000);
      const same = a.sound.subarray(0, size).equals(b.sound.subarray(0, size));
      results[title.toLowerCase()] = { seconds, same };
      console.log(title, { seconds, same });
      assert.ok(same && seconds > 10, "The sound differs");
    }
  }
  if (wants("offline")) {
    // Killed while its track plays, then opened again.
    for (const [i, title] of ["Last", "Hurt", "Gone"].entries())
      song(
        join(input, title + ".wav"),
        900 + 10 * i,
        "-c:a pcm_s16le -metadata title=" + title,
      );
    await studio.send("import");
    await studio.until(
      "the last tracks",
      `(await ask("library")).songs.filter(s=>["Last","Hurt","Gone"].includes(s.title)).length===3`,
      120000,
    );
    await laptop.until("its row", listed("Last"));
    await laptop.evaluate(clickToSound("Last"));
    await delay(9000);
    const before = await laptop.evaluate(`deck()`);
    kill(studio.child.pid);
    const gone = Date.now();
    // Asking for a snapshot here would take the message from the window.
    await laptop.until(
      "offline",
      `document.querySelector('[data-id="computer-bar"]').textContent.includes("Offline")`,
    );
    results.killed = { noticed: (Date.now() - gone) / 1000 };
    results.killed.words = await laptop.until(
      "the message",
      `document.querySelector(".toast")?.textContent.match(/Studio is offline.*/)?.[0]`,
      5000,
    );
    results.killed.said = (Date.now() - gone) / 1000;
    await laptop.shot("offline-playing");
    await laptop.until("the end of what is here", `!(await deck()).playing`);
    const after = await laptop.evaluate(`deck()`);
    results.killed.played = (after.pos - before.pos) / 48000;
    results.killed.row = await laptop.evaluate(`(async()=>{
      const row=[...document.querySelectorAll(".song")].find(r=>r.textContent.includes("Flac")||r.textContent.includes("Last"));
      row.click();row.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));await nap(400);
      return row.querySelector(".rowIssue")?.textContent})()`);
    await laptop.shot("offline-list");
    console.log("killed", results.killed);
    studio = await open("Studio", slow);
    const opened = Date.now();
    await laptop.until("online again", online(true));
    results.back = { noticed: (Date.now() - opened) / 1000 };
    await laptop.until(
      "more of the track",
      `(await ask("snapshot")).room.arriving?.[0]?.prepared>${Math.ceil(after.pos / 12000) + 60}`,
    );
    await laptop.evaluate(control("play"));
    await laptop.until("sound again", `(await deck()).playing`);
    await laptop.until(
      "the whole copy",
      `!(await ask("snapshot")).room.arriving`,
      400000,
    );
    results.back.whole = (Date.now() - opened) / 1000;
    assert.ok(await laptop.evaluate(`(await deck()).playing`));
    console.log("back", results.back);

    // The start of a copy is damaged. The deck plays on, and nothing of it
    // becomes a track here.
    await eject(laptop);
    await laptop.evaluate(clickToSound("Hurt"));
    await delay(3000);
    await eject(laptop);
    await delay(3000);
    const copies = join(laptop.root, "Computer audio");
    const kept = readdirSync(copies);
    const hurt = kept.find((f) => f.startsWith("partial-"));
    const bytes = readFileSync(join(copies, hurt));
    bytes[100000] ^= 1;
    writeFileSync(join(copies, hurt), bytes);
    await laptop.evaluate(clickToSound("Hurt"));
    await laptop.until(
      "the words",
      `document.querySelector(".toast")?.textContent.includes("Copy failed")`,
      400000,
    );
    await laptop.until(
      "the rest of the track",
      `(await ask("snapshot")).room.arriving?.[0]?.available_ranges[0]?.[1]===(await deck()).length`,
    );
    assert.ok(await laptop.evaluate(`(await deck()).playing`));
    assert.ok(!readdirSync(copies).some((f) => hurt.endsWith(f)));

    // The network goes without a goodbye, while Studio decodes a track.
    await eject(laptop);
    await laptop.evaluate(
      `([...document.querySelectorAll(".song")].find(r=>r.textContent.includes("Gone")).dispatchEvent(new MouseEvent("dblclick",{bubbles:true})))`,
    );
    await delay(700);
    lines.cut = true;
    const lost = Date.now();
    await laptop.until("offline", online(false));
    results.lost = (Date.now() - lost) / 1000;
    await laptop.until("a free deck", `!(await ask("snapshot")).copying`, 5000);
    assert.ok(results.lost < 10, "Noticed late");
    console.log("network lost, noticed after", results.lost);
  }
} finally {
  writeFileSync(join(run, "results.json"), JSON.stringify(results, null, 2));
  console.log(run);
}
console.log(JSON.stringify(results, null, 2));
process.exit(0);
