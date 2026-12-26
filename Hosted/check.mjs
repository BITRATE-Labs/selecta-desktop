/** Two real browser desks, a throwaway authenticated gateway and a local Rooms relay.
 * Build the hosted-clock example and listener WASM before running this check.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, controls, serve } from "../web/cdp.mjs";
import { listenBroker } from "./broker.mjs";

const root = join(import.meta.dirname, "..");
const run = join(root, "work", "hosted-check", String(Date.now()));
const site = join(run, "site");
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const binary = join(
  target,
  "debug",
  "examples",
  process.platform === "win32" ? "hosted-clock.exe" : "hosted-clock",
);
assert.ok(existsSync(binary), "Build hosted-clock first");
mkdirSync(run, { recursive: true });
const localRelay = "127.0.0.1:8797";
assert.equal(
  spawnSync(
    process.execPath,
    [
      join(root, "node_modules/vite/bin/vite.js"),
      "build",
      join(root, "web"),
      "--outDir",
      site,
      "--emptyOutDir",
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        VITE_SELECTA_RELAY: localRelay,
        VITE_SELECTA_HOSTED: "1",
      },
      stdio: "inherit",
    },
  ).status,
  0,
);
copyFileSync(
  join(target, "wasm32-unknown-unknown/release/selecta_web.wasm"),
  join(site, "listener.wasm"),
);
const server = await serve(site);
const origin = "http://127.0.0.1:" + server.address().port;
const secret = randomBytes(32).toString("hex");
const cookie = "creator=" + randomBytes(32).toString("hex");
const broker = listenBroker({ binary, secret, localRelay, capacity: 1 });
await once(broker, "listening");
const route = "/api/hosted/rooms";
const endpoint = "http://127.0.0.1:" + broker.address().port + route;
const request = (account) =>
  fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + secret,
      "X-Selecta-Account": account,
      "X-Selecta-Host": "1",
    },
  });
const [files] = server.listeners("request");
server.removeListener("request", files);
server.on("request", async (req, res) => {
  if (req.url !== route) return files(req, res);
  if (
    req.method !== "POST" ||
    req.headers.origin !== origin ||
    req.headers.cookie !== cookie ||
    req.headers["x-selecta-host"] !== "1"
  )
    return res.writeHead(403).end();
  const response = await request("creator");
  res
    .writeHead(response.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    })
    .end(await response.text());
});
const relay = spawn(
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
    "8797",
    "--local",
    "--var",
    "LOCAL_HTTP:1",
    "--var",
    "ORIGINS:" + origin,
    "--show-interactive-dev-session=false",
  ],
  {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    shell: true,
    windowsHide: true,
  },
);
const pages = [];
async function wait(label, fn) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > 30000) throw Error("Timed out: " + label);
    await delay(150);
  }
}
async function desk(name, creator = false) {
  const edge = await browser(join(run, name), run, ["--mute-audio"]);
  pages.push(edge);
  const p = edge.page,
    d = controls(p);
  await d.size(1440, 900);
  if (creator)
    await p.call("Network.setCookie", {
      url: origin,
      name: "creator",
      value: cookie.slice(8),
      httpOnly: true,
    });
  await p.call("Page.navigate", { url: origin + "/app.html" });
  await wait("start", () =>
    p.evaluate("!!document.querySelector('[data-id=practice-start]')"),
  );
  await d.click("[data-id=practice-start]");
  await wait("decks", () => p.evaluate("!!document.querySelector('.deck')"));
  return d;
}
const owner = (s) =>
  s.room.online &&
  s.room.group?.timing.hosted &&
  !s.room.group.timing.leader &&
  s.room.group.people.some(
    (p) => p.role === s.room.role && p.access === "owner" && p.live,
  );
async function supplyTrack(d, p) {
  // Only Ada imports this file. Ben must receive it through the room.
  const file = join(run, "Hosted 120.wav");
  const data = Buffer.alloc(44 + 48000 * 35 * 2);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(48000, 24);
  data.writeUInt32LE(96000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  for (let f = 0; f < 48000 * 35; f++) {
    const t = (f % 24000) / 48000;
    data.writeInt16LE(
      Math.round(
        (1800 + 8000 * Math.exp(-40 * t)) * Math.sin(2 * Math.PI * 220 * t),
      ),
      44 + 2 * f,
    );
  }
  writeFileSync(file, data);
  const { root: doc } = await p.call("DOM.getDocument", { depth: -1 });
  const { nodeId } = await p.call("DOM.querySelector", {
    nodeId: doc.nodeId,
    selector: "[data-id=music-files]",
  });
  await p.call("DOM.setFileInputFiles", { nodeId, files: [file] });
  await wait(
    "creator import",
    async () => (await d.read("library")).songs.length === 1,
  );
  const [{ id }] = (await d.read("library")).songs;
  await d.read("control", { change: { op: "select", side: 0, id } });
  const ready = await d.until(
    "creator deck ready",
    (s) =>
      s.view.board.decks[0].id === id &&
      s.view.board.decks[0].length > 0 &&
      !s.room.group.decks[0].waiting,
    60000,
  );
  const change = {
    id,
    rev: ready.view.board.decks[0].rev,
    side: 0,
    next_beat: false,
  };
  await d.read("control", { change: { ...change, op: "fader", value: 1 } });
  await delay(300);
  await d.read("control", { change: { ...change, op: "play", value: 0 } });
  return id;
}
try {
  assert.equal((await fetch(endpoint, { method: "POST" })).status, 403);
  await wait("local relay", () =>
    fetch("http://" + localRelay + "/v1/rooms", { headers: { Origin: origin } })
      .then((r) => r.ok)
      .catch(() => false),
  );
  const a = await desk("Ada", true),
    b = await desk("Ben");
  await assert.rejects(
    () => b.read("room", { attempt: 1, name: "Ben" }),
    /Sign in/,
  );
  await a.read("room", { attempt: 2, name: "Ada" });
  const state = await a.until("creator online", owner);
  assert.ok(
    state.room.invite && !state.room.invite.includes("/"),
    "Private creator credential must stay out of room invites",
  );
  assert.equal((await request("creator")).status, 409);
  assert.equal((await request("other")).status, 503);
  console.log(
    "Authenticated creation, owner claim and capacity checks passed.",
  );
  await b.read("join", { attempt: 3, name: "Ben", invite: state.room.invite });
  await b.until(
    "second DJ",
    (s) =>
      s.room.online &&
      s.room.group?.people.some(
        (p) => p.name === "Ben" && p.live && p.access === "member",
      ),
  );
  await a.until(
    "both live",
    (s) => s.room.group?.people.filter((p) => p.live).length === 2,
  );
  const id = await supplyTrack(a, pages[0].page);
  const remotePlaying = (s) =>
    s.view.board.decks[0].id === id && s.view.board.decks[0].playing;
  await b.until("shared track playing", remotePlaying);
  await wait("second DJ hears the track", () =>
    pages[1].page.evaluate("selectaSounds.at(-1)?.on"),
  );
  await pages[1].page.evaluate("selectaCapture()");
  await delay(2000);
  console.log("Both DJs are live. Closing creator while playing.");
  pages.shift().close();
  await b.until("next owner", (s) => owner(s) && remotePlaying(s), 45000);
  await delay(2000);
  const sounding = await pages[0].page.evaluate(
    "selectaProofs().then(list=>list.filter(p=>p.envelope.some(v=>v>0)).map(p=>p.window))",
  );
  assert.ok(
    sounding.length >= 2,
    "Expected audible mixer output across ownership change",
  );
  assert.equal(await pages[0].page.evaluate("selectaSounds.at(-1)?.on"), true);
  console.log(
    "Audible mixer windows across ownership change:",
    sounding.length,
  );
  await b.read("manage", {
    change: { action: "open_control", enabled: false },
  });
  await b.until(
    "new owner changed room settings",
    (s) => owner(s) && s.room.group.settings.open_control === false,
  );
  await b.read("offline", { endShared: true });
  console.log(
    "Hosted clock survived loss of the creator. The second DJ took ownership and changed room settings.",
  );
} finally {
  for (const page of pages) page.close();
  server.close();
  server.closeAllConnections();
  broker.close();
  broker.closeAllConnections();
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(relay.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
  else relay.kill();
}
