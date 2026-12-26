// Two copies of Selecta for Windows talk through a local relay, and a third
// only listens to the room. Each uses its own lab profile, a fake microphone
// that plays a generated file, and muted outputs. Proves that voice reaches
// the other DJ and never the mix, a recording, the OBS feed, the stream
// picture or a listener.
//
// Needs the built app and `npx wrangler` (network once). Nothing is deployed
// and the installed Selecta is never touched.
// Run: node Tests/voice-pair.mjs   Writes work/voice-pair/<run>/.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { createServer } from "node:net";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { at, loudness, mix, quiet, RATE, spoken } from "./voice-sounds.mjs";

const run = resolve(
  "work/voice-pair",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
const app = join(run, "app");
const shots = resolve("work/shots");
for (const d of [app, shots]) mkdirSync(d, { recursive: true });
const built = join(process.env.CARGO_TARGET_DIR || resolve("target"), "debug");
copyFileSync(join(built, "selecta-desktop.exe"), join(app, "Selecta.exe"));
copyFileSync(join(built, "selecta-clock.exe"), join(app, "SelectaClock.exe"));

function wav(path, x, channels = 1) {
  const b = Buffer.alloc(44 + x.length * channels * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * channels * 2, 28);
  b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  x.forEach((v, i) => {
    const n = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
    for (let c = 0; c < channels; c++)
      b.writeInt16LE(n, 44 + (i * channels + c) * 2);
  });
  writeFileSync(path, b);
}
const voices = spoken();
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
probe.close();
await once(probe, "close");
const relay = spawn(
  "npx",
  `--yes wrangler@4 dev --config Rooms/wrangler.jsonc --ip 127.0.0.1 --port ${port} --local --persist-to ${JSON.stringify(join(run, "relay"))} --var LOCAL_HTTP:1 --show-interactive-dev-session=false`.split(
    " ",
  ),
  { stdio: "ignore", shell: true, windowsHide: true },
);
const children = [];
const stop = () => {
  for (const c of children) c.kill();
  spawnSync("taskkill", ["/pid", String(relay.pid), "/t", "/f"], {
    stdio: "ignore",
  });
};
process.once("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => process.exit(1));

async function open(name, seed) {
  const root = join(run, name);
  mkdirSync(join(root, "Input"), { recursive: true });
  // One steady track per profile, so its own sound is easy to tell apart.
  const track = Float32Array.from(
    { length: 40 * RATE },
    (_, i) => 0.3 * Math.sin((2 * Math.PI * (300 + 7 * seed) * i) / RATE),
  );
  wav(join(root, "Input", "Calibrate.wav"), track, 2);
  const mic = join(root, "mic.wav");
  const said = voices[children.length % voices.length];
  wav(mic, mix(quiet(said.length / RATE), at(said, -24, loudness(said))));
  const child = spawn(
    join(app, "Selecta.exe"),
    ["--lab", root, "internet-voice"],
    {
      cwd: app,
      stdio: "ignore",
      env: {
        ...process.env,
        SELECTA_ROOMS_LOCAL: `127.0.0.1:${port}`,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
          "--remote-debugging-port=0",
          // The check needs no drawing, and shots come out the same.
          "--disable-gpu",
          "--mute-audio",
          "--use-fake-device-for-media-stream",
          `--use-file-for-fake-audio-capture=${mic}`,
        ].join(" "),
      },
    },
  );
  children.push(child);
  const data = join(root, "WebView");
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    await delay(150);
    assert.equal(child.exitCode, null, name + " closed");
    try {
      const file = readdirSync(data, { recursive: true }).find((f) =>
        f.endsWith("DevToolsActivePort"),
      );
      const devtools = parseInt(readFileSync(join(data, file), "utf8"), 10);
      page = (
        await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json()
      ).find((p) => p.type === "page" && /tauri\.localhost/.test(p.url));
    } catch {
      // Still starting.
    }
  }
  assert.ok(page, name + " has no window");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = fail;
  });
  let id = 0;
  const waiting = new Map();
  const logs = [];
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Log.entryAdded") logs.push(m.params.entry.text);
    if (m.method === "Runtime.exceptionThrown")
      logs.push(m.params.exceptionDetails.exception?.description ?? "error");
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const call = async (method, params = {}) => {
    const n = ++id;
    const reply = new Promise((ok) => waiting.set(n, ok));
    socket.send(JSON.stringify({ id: n, method, params }));
    const { result, error } = await reply;
    if (error) throw Error(method + " " + error.message);
    return result;
  };
  const evaluate = async (expression) => {
    const r = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw Error(
        name +
          ": " +
          (r.exceptionDetails.exception?.description ??
            r.exceptionDetails.exception?.value ??
            r.exceptionDetails.text),
      );
    return r.result.value;
  };
  await call("Runtime.enable");
  await call("Log.enable");
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const send = (cmd, params = {}) =>
    evaluate(
      `window.__TAURI_INTERNALS__.invoke("request",{req:${JSON.stringify({ cmd, ...params })}})`,
    );
  const until = async (what, expression, ms = 20000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await evaluate(expression).catch(() => undefined);
      if (v) return v;
      if (Date.now() > end)
        throw Error(`${name}: ${what}. ${logs.slice(-5).join(" | ")}`);
      await delay(60);
    }
  };
  const press = async (id) => {
    await until(id, `!!document.querySelector('[data-id="${id}"]:enabled')`);
    await evaluate(`document.querySelector('[data-id="${id}"]').click()`);
  };
  const shot = async (file) => {
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shots, file + ".png"), Buffer.from(data, "base64"));
  };
  await until("library", `!!document.querySelector(".emptyLibrary,.song")`);
  return { name, root, child, call, evaluate, send, until, press, shot, logs };
}
const results = {};
const desks = [];
const speaking = (role) =>
  `!!document.querySelector('.roomFaces [data-voice="${role}"][data-speaking]')`;

let code = 1;
try {
  for (let i = 0; ; i++) {
    assert.ok(i < 600, "The local relay did not start");
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break;
    } catch {
      await delay(500);
    }
  }
  const [host, friend, radio] = await Promise.all([
    open("host", 11),
    open("friend", 23),
    open("radio", 37),
  ]);
  desks.push(host, friend, radio);
  // Pictures without asking VRDex: a drawn face for each profile.
  for (const desk of [host, friend])
    await desk.evaluate(`(()=>{
      const real=window.fetch;
      window.fetch=async(url,o)=>{
        const body=typeof o?.body==="string"&&o.body.includes("vrdex_picture")&&JSON.parse(o.body).req;
        if(!body)return real(url,o);
        const hue=body.slug==="ana"?160:290;
        return new Response(JSON.stringify("data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl('+hue+' 45% 32%)"/><circle cx="32" cy="25" r="12" fill="hsl('+hue+' 60% 78%)"/><path d="M8 64c0-18 11-25 24-25s24 7 24 25z" fill="hsl('+hue+' 60% 65%)"/></svg>')),
          {headers:{"Tauri-Response":"ok","content-type":"application/json"}});
      };
      localStorage.setItem("selecta-setup-v1","done");
      localStorage.setItem("selecta.vrdex.pictures.v1","true");
      dispatchEvent(new Event("selecta-profile"));
    })()`);
  results.names = await host.evaluate(
    `navigator.mediaDevices.enumerateDevices().then(l=>l.map(d=>[d.kind,!!d.label]))`,
  );

  const attempt = 1;
  await host.send("room", {
    attempt,
    name: "Ana",
    profile: { id: "ana", slug: "ana" },
  });
  const invite = await host.until(
    "room",
    `window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"snapshot"}}).then(s=>s.room.online&&s.room.invite)`,
  );
  await friend.send("join", {
    attempt,
    invite,
    name: "Beto",
    profile: { id: "beto", slug: "beto" },
  });
  const role = (desk) =>
    desk.until(
      "role",
      `window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"snapshot"}}).then(s=>s.room.online&&s.room.group?.people.length>1&&s.room.role)`,
    );
  const [ana, beto] = [await role(host), await role(friend)];
  await host.send("manage", {
    change: { action: "listener_code", name: "Voice check" },
  });
  const listen = await host.until(
    "listener code",
    `(async()=>{const ask=req=>window.__TAURI_INTERNALS__.invoke("request",{req});
      const s=await ask({cmd:"snapshot"});if(s.room.group.settings.listed!=="Listener code active")return;
      let n=BigInt("0x"+s.room.public_id.slice(0,10)),code="";for(let i=0;i<6;i++){code=(n%36n).toString(36).toUpperCase()+code;n/=36n}
      return (await ask({cmd:"public_rooms",code}))[0]?.invite})()`,
  );
  await radio.send("join", { attempt, invite: listen, name: "" });
  await radio.until(
    "listening",
    `window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"snapshot"}}).then(s=>s.room.online&&s.room.group?.people.some(p=>p.role===s.room.role&&p.access==="listener"))`,
  );

  // The first join: one sheet, nothing opens before a press.
  await host.press("voice-join");
  await host.until("setup", `!!document.querySelector(".voiceSheet")`);
  await delay(300);
  await host.shot("voice-1-setup-first-1440");
  results.pickedNothing = await host.evaluate(
    `document.querySelector('[data-id="voice-confirm"]').disabled`,
  );
  const setUp = async (desk, mode) => {
    if (!(await desk.evaluate(`!!document.querySelector(".voiceSheet")`)))
      await desk.press("voice-join");
    await desk.press("voice-both");
    await desk.until(
      "microphone",
      `document.querySelector(".voiceMeter")&&parseFloat(document.querySelector(".voiceMeter").style.getPropertyValue("--level"))>5`,
    );
    await desk.until(
      "outputs",
      `[...document.querySelector('[data-id="voice-output"]').options].some(o=>o.value)`,
    );
    await desk.evaluate(`(()=>{const s=document.querySelector('[data-id="voice-output"]');
      const o=[...s.options].find(o=>o.value);
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,o.value);
      s.dispatchEvent(new Event("change",{bubbles:true}))})()`);
    await desk.press("voice-mode-" + mode);
  };
  await setUp(host, "push");
  const meter = `parseFloat(document.querySelector(".voiceMeter").style.getPropertyValue("--level"))>40`;
  await host.until("a moving meter", meter);
  await host.shot("voice-2-setup-1440");
  await host.evaluate(
    `document.querySelector('[data-id="voice-style-toggle"]').click()`,
  );
  await host.press("voice-confirm");
  await setUp(friend, "voice");
  await friend.press("voice-confirm");
  for (const [desk, other] of [
    [host, "Beto"],
    [friend, "Ana"],
  ]) {
    await desk.press("room");
    await desk.until(
      "direct link to " + other,
      `[...document.querySelectorAll('.voicePerson')].some(p=>p.querySelector('b').textContent==="${other}"&&/^(In voice|Muted)$/.test(p.querySelector('small').textContent))`,
    );
    await desk.evaluate(
      `document.querySelector('dialog[open] button[aria-label="Close"]').click()`,
    );
  }

  // Recordings, the OBS feed and a playing deck, before anyone speaks.
  await host.send("import");
  const song = await host.until(
    "track",
    `window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"library"}}).then(l=>l.songs[0]&&{id:l.songs[0].id,marks:l.songs[0].marks})`,
  );
  await host.send("control", {
    change: { op: "select", side: 0, rev: 0, ...song },
  });
  const deck = `window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"snapshot"}}).then(s=>{const d=s.view.board.decks[0];return d.id==="${song.id}"&&!s.room.group.loading?.[0]?.waiting&&d.rev})`;
  let rev = await host.until("loaded", deck);
  await delay(2500);
  const takes = {};
  for (const desk of [host, friend])
    takes[desk.name] = await desk.send("start", { replay: false, wav: true });
  const feeds = {};
  const taps = [];
  for (const desk of [host, friend, radio]) {
    const { url } = await desk.send("obs", { enable: true });
    const parts = [];
    feeds[desk.name] = parts;
    await new Promise((ok, fail) => {
      const tap = get(url, (res) => {
        res.on("data", (d) => parts.push(d));
        ok();
      });
      tap.on("error", fail);
      taps.push(tap);
    }).catch((e) => {
      throw Error(desk.name + " feed: " + e.message);
    });
  }
  const move = async (op, value = 0) => {
    rev = await host.until("deck", deck);
    await host.send("control", {
      change: { op, side: 0, value, id: song.id, rev },
    });
  };
  await move("fader", 1);
  await move("play");

  // Beto uses voice activity. He joined muted, so nobody hears him yet.
  await friend.until(
    "muted",
    `!!document.querySelector('[data-id="voice-unmute"]')`,
  );
  await delay(1500);
  results.closedBeforeTalk = !(
    (await host.evaluate(speaking(beto))) ||
    (await friend.evaluate(speaking(ana)))
  );
  await friend.press("voice-unmute");
  const t0 = Date.now();
  await host.until("Ana hears Beto", speaking(beto));
  results.unmute_to_ring_ms = Date.now() - t0;
  await host.evaluate(`(()=>{const b=document.querySelector('.voiceBar [data-id="voice-talk"]');
    b.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0,isPrimary:true}))})()`);
  const t1 = Date.now();
  await friend.until("Beto hears Ana", speaking(ana));
  results.talk_to_ring_ms = Date.now() - t1;
  await host.press("room");
  await host.until(
    "people",
    `document.querySelectorAll('.voicePerson').length===2`,
  );
  const both = `['${ana}','${beto}'].every(r=>document.querySelector('.voicePerson [data-voice="'+r+'"][data-speaking]'))`;
  await host.until("both speaking", both, 40000);
  await host.shot("voice-4-people-1440");
  await host.evaluate(
    `document.querySelector('dialog[open] button[aria-label="Close"]').click()`,
  );
  await host.until(
    "both speaking in the title bar",
    `${speaking(ana)}&&${speaking(beto)}`,
    40000,
  );
  await host.shot("voice-3-talking-1440");
  results.pictures = await host.evaluate(
    `document.querySelectorAll('.roomFaces img').length`,
  );
  assert.equal(results.pictures, 2, "a face has no picture");
  results.titleBarOver = await host.evaluate(
    `Math.round(document.querySelector("header .windowTools").getBoundingClientRect().right-innerWidth)`,
  );
  assert.ok(results.titleBarOver <= 0, "the window buttons were pushed out");
  await friend.until(
    "friend sees both",
    `${speaking(ana)}&&${speaking(beto)}`,
    40000,
  );
  await friend.shot("voice-3b-talking-friend-1440");

  // The deck stops. From here the mix is pure silence while both talk on.
  await delay(3000);
  await move("pause");
  await delay(1000);
  let heard = 0;
  const end = Date.now() + 9000;
  while (Date.now() < end) {
    const now = await Promise.all([
      host.evaluate(speaking(beto)),
      friend.evaluate(speaking(ana)),
    ]);
    if (now[0] && now[1]) heard++;
    await delay(50);
  }
  results.ticksBothHeardInSilence = heard;
  assert.ok(heard > 10, "nobody spoke during the silent part");

  await host.evaluate(
    `document.querySelector('[data-id="voice-options"]').click()`,
  );
  await delay(300);
  await host.shot("voice-5-menu-1440");
  await host.press("voice-settings");
  await host.until("a moving meter", meter);
  await host.shot("voice-6-settings-1440");
  await host.evaluate(
    `document.querySelector('[data-id="voice-mode-voice"]').click()`,
  );
  // Choosing voice activity mutes, and a muted meter rests.
  await host.press("voice-unmute");
  await host.until("a moving meter", meter);
  await host.shot("voice-7-settings-activity-1440");
  await host.evaluate(`document.querySelector('.voiceSheet .primary').click()`);

  // A listener has no voice chat and is refused the messages.
  results.listenerRefused = await radio
    .send("sharing", { action: "voice" })
    .then(
      () => false,
      (e) => /active DJ/.test(e.message),
    );
  assert.ok(results.listenerRefused, "a listener read voice messages");
  assert.ok(
    !(await radio.evaluate(
      `!!document.querySelector('.voiceBar,.voiceJoin,.voicePanel')`,
    )),
  );

  for (const desk of [host, friend]) await desk.send("stop");
  for (const tap of taps) tap.destroy();

  // Leaving is quick on both sides.
  await friend.evaluate(
    `document.querySelector('[data-id="voice-leave"]').click()`,
  );
  await friend.until(
    "left",
    `!!document.querySelector('[data-id="voice-join"]')`,
  );
  await host.evaluate(
    `document.querySelector('[data-id="voice-leave"]').click()`,
  );
  await host.until(
    "left",
    `!!document.querySelector('[data-id="voice-join"]')`,
  );
  results.logs = [host, friend, radio].flatMap((d) =>
    d.logs.map((l) => d.name + ": " + l),
  );

  // What each of them recorded or sent out.
  const chunk = (b, id) => {
    for (let o = 12; o + 8 <= b.length;) {
      const name = b.toString("latin1", o, o + 4);
      const size = b.readUInt32LE(o + 4);
      if (name === id) return [o + 8, size];
      o += 8 + size + (size % 2);
    }
    throw Error("No " + id);
  };
  /** Stereo floats of a WAV or of the endless feed. */
  const sound = (b) => {
    const [fmt] = chunk(b, "fmt ");
    const bits = b.readUInt16LE(fmt + 14);
    const [from] = chunk(b, "data");
    const step = bits / 8;
    const n = Math.floor((b.length - from) / step);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++)
      x[i] =
        bits === 32
          ? b.readFloatLE(from + i * 4)
          : bits === 24
            ? b.readIntLE(from + i * 3, 3) / 2 ** 23
            : b.readInt16LE(from + i * 2) / 32768;
    return x;
  };
  /** One tone was played. Everything else would be someone's voice. */
  const verdict = (x) => {
    const w = (2 * Math.PI * (300 + 7 * 11)) / RATE;
    // x[n] = 2 cos(w) x[n-1] - x[n-2] holds for one steady tone and for
    // silence, whatever its level.
    const left = (n) => x[2 * n];
    const frames = Math.floor(x.length / 2);
    let silent = 0;
    let run = 0;
    let tone = 0;
    let odd = 0;
    for (let n = 2; n < frames; n++) {
      run = left(n) === 0 ? run + 1 : 0;
      silent = Math.max(silent, run);
      if (left(n) && left(n - 1) && left(n - 2)) {
        tone++;
        const off = Math.abs(
          left(n) - 2 * Math.cos(w) * left(n - 1) + left(n - 2),
        );
        if (off > 0.002) odd++;
      }
    }
    return {
      seconds: +(frames / RATE).toFixed(1),
      tone_s: +(tone / RATE).toFixed(1),
      not_the_tone_ms: +((1000 * odd) / RATE).toFixed(1),
      silent_s: +(silent / RATE).toFixed(1),
    };
  };
  results.sound = {};
  for (const desk of [host, friend]) {
    const take = join(desk.root, "Takes", takes[desk.name], "master.wav");
    assert.ok(existsSync(take), take);
    results.sound[desk.name + " recording"] = verdict(
      sound(readFileSync(take)),
    );
  }
  for (const [name, parts] of Object.entries(feeds))
    results.sound[name + " OBS feed"] = verdict(sound(Buffer.concat(parts)));
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 1));
  console.log(JSON.stringify(results, null, 1));
  for (const [name, v] of Object.entries(results.sound)) {
    assert.ok(v.tone_s > 5, name + " never had the music");
    assert.ok(v.silent_s > 8, name + " was not silent while they talked");
    assert.ok(v.not_the_tone_ms < 50, name + " holds something else");
  }
  assert.ok(results.closedBeforeTalk);
  code = 0;
  console.log("PASS voice pair. Screenshots in work/shots");
} catch (e) {
  console.error(e.stack);
  for (const desk of desks) {
    await desk.shot("voice-failed-" + desk.name).catch(() => {});
    console.error(
      desk.name,
      await desk
        .evaluate(
          `document.querySelector('.voiceBar,.voiceJoin')?.innerText+" | "+document.querySelector('.voiceMenu')?.textContent+" | "+[...document.querySelectorAll('.toast')].map(x=>x.textContent)`,
        )
        .catch(() => ""),
      desk.logs.slice(-6),
    );
  }
  writeFileSync(join(run, "result.json"), JSON.stringify(results, null, 1));
}
process.exit(code);
