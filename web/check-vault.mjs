// Exercise the production browser build against the website's in-memory test
// bridge. Only generated audio, disposable profiles and loopback addresses.
//   SELECTA_SDK_ROOT=<website checkout> node web/check-vault.mjs [web/dist]
// Without the SDK, check that the public build offers local music only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, controls, serve } from "./cdp.mjs";
import worker from "./worker.mjs";
import { checkFriends } from "./check-friends.mjs";

const sdk = process.env.SELECTA_SDK_ROOT;
const site = resolve(process.argv[2] ?? "web/dist");
const cloud = "https://upbeat-cormorant-912.convex.cloud";
const local = "127.0.0.1";
const here = resolve("work/vault-check");
mkdirSync(here, { recursive: true });
const out = mkdtempSync(join(here, "run-"));
const source = join(out, "test-tone.wav");
const rate = 48000;
// Larger than one playback response. Both parts must check the grant.
const samples = 47 * rate;
const wav = Buffer.alloc(44 + samples * 2);
wav.write("RIFF");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24);
wav.writeUInt32LE(2 * rate, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < samples; i++)
  wav.writeInt16LE(
    Math.round(15000 * Math.sin((2 * Math.PI * 331 * i) / rate)),
    44 + i * 2,
  );
const sha = createHash("sha256").update(wav).digest("hex");
writeFileSync(source, wav);

const native = globalThis.fetch;
const loopback = (server) => "http://" + local + ":" + server.address().port;
const logs = [];
const actions = [];
const offered = [];
const storage = [];
let edge, bridge, store, app, failed;
let stale = false;
const stop = () => {
  edge?.close();
  bridge?.kill();
  app?.close();
  store?.close();
};
process.once("exit", stop);
const watchdog = setTimeout(() => {
  console.error("Vault check timed out");
  process.exit(1);
}, 120000);

async function body(req) {
  const chunks = [];
  for await (const part of req) chunks.push(part);
  return Buffer.concat(chunks);
}

async function startBridge() {
  const probe = createServer().listen(0, local);
  await once(probe, "listening");
  const url = loopback(probe);
  const port = String(probe.address().port);
  probe.close();
  await once(probe, "close");
  const env = { SELECTA_BRIDGE_PORT: port, NO_COLOR: "1" };
  for (const key of [
    "SystemRoot",
    "PATH",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PATHEXT",
  ])
    if (process.env[key]) env[key] = process.env[key];
  bridge = spawn(
    process.execPath,
    [
      resolve(sdk, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      "packages/schema/desktop-bridge/vitest.config.ts",
      "--pool",
      "threads",
      "--maxWorkers",
      "1",
      "--no-cache",
      "--configLoader",
      "runner",
    ],
    { cwd: sdk, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  bridge.stderr.resume();
  let ready = false;
  bridge.stdout.on("data", (chunk) => {
    if (String(chunk).includes("Serving " + url)) ready = true;
  });
  for (let i = 0; i < 300 && !ready && bridge.exitCode === null; i++)
    await delay(100);
  assert(ready, "Could not start the local website test bridge.");
  assert((await native(url + "/bridge/new", { method: "POST" })).ok);
  return url;
}

async function run() {
  const fixture = {};
  assert.equal(existsSync(join(site, "vault-transfer.js")), !!sdk);
  const headers = readFileSync(join(site, "_headers"), "utf8");
  assert.equal(headers.includes(cloud), !!sdk);
  const base = sdk ? await startBridge() : undefined;
  app = await serve(site);
  const origin = loopback(app);
  const proxy = (handler) => (req, res) =>
    handler(req, res).catch((e) => {
      failed = e;
      res.writeHead(500);
      res.end();
    });
  if (sdk) {
    // Storage gets its own origin. Exercise the browser's preflight, CSP,
    // binary upload and download without sending a bearer token to storage.
    store = createServer(
      proxy(async (req, res) => {
        assert(req.url.startsWith("/api/storage/"));
        assert.equal(req.headers.origin, origin);
        assert(!req.headers.authorization && !req.headers.cookie);
        const cors = {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Headers": "content-type",
          "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        };
        storage.push(req.method);
        if (req.method === "OPTIONS") {
          res.writeHead(204, cors);
          return res.end();
        }
        const bytes = req.method === "POST" ? await body(req) : undefined;
        if (bytes) {
          assert.equal(bytes.length, wav.length);
          assert(!bytes.includes(wav.subarray(200, 512)));
          fixture.bytes = bytes;
        }
        const upstream = await native(base + req.url, {
          method: req.method,
          body: bytes,
          redirect: "error",
        });
        res.writeHead(upstream.status, cors);
        res.end(Buffer.from(await upstream.arrayBuffer()));
      }),
    ).listen(0, local);
    await once(store, "listening");
  }
  const env = {
    SELECTA_VAULT_SESSION: randomBytes(32).toString("hex"),
    SELECTA_VAULT_SHA256: sdk
      ? createHash("sha256")
          .update(readFileSync(join(site, "vault-transfer.js")))
          .digest("hex")
      : undefined,
  };
  const files = app.listeners("request")[0];
  const storageURL = store && loopback(store);
  const replaceOrigin = (s) => (sdk ? s.replaceAll(cloud, storageURL) : s);
  const policy = replaceOrigin(
    headers.match(/Content-Security-Policy: ([^\r\n]+)/i)[1],
  );
  app.removeAllListeners("request");
  app.on(
    "request",
    proxy(async (req, res) => {
      if (req.url.startsWith("/api/vault/")) {
        assert(sdk);
        assert.equal(req.headers.authorization, undefined);
        assert.match(req.headers["x-selecta-tab"], /^[a-f0-9]{32}$/);
        const result = await worker.fetch(
          new Request(origin + req.url, {
            method: req.method,
            headers: req.headers,
            body: await body(req),
          }),
          env,
        );
        logs.push(req.url.slice(11) + " " + result.status);
        res.writeHead(result.status, Object.fromEntries(result.headers));
        const bytes = Buffer.from(await result.arrayBuffer());
        if (["connect", "account", "status"].includes(req.url.slice(11))) {
          assert.doesNotMatch(
            bytes.toString(),
            /sk_[\w-]{40}|"deviceCode"|"memberId"/,
          );
        }
        return res.end(bytes);
      }
      res.setHeader("Content-Security-Policy", policy);
      if (req.url === "/app" || /^\/(?:assets\/)?[\w.-]+\.js$/.test(req.url)) {
        const html = req.url === "/app";
        const file = join(site, html ? "app.html" : req.url);
        res.writeHead(200, {
          "content-type": html ? "text/html" : "text/javascript",
        });
        return res.end(replaceOrigin(readFileSync(file, "utf8")));
      }
      files(req, res);
    }),
  );
  function checkAccountRequest(endpoint, init) {
    if (endpoint.pathname === "/api/mcp/connect") {
      assert(!init.headers.authorization);
      const args = JSON.parse(init.body);
      offered.push(args.scopes);
      assert(!args.key);
    } else assert(init.headers.authorization?.startsWith("Bearer "));
    if (endpoint.pathname === "/api/vault/private") {
      const args = JSON.parse(Buffer.from(init.body));
      actions.push(args.operation);
      if (args.operation === "commit") fixture.commit = args;
      if (args.operation === "start") {
        fixture.track = args.track;
        assert.equal(args.track.fileSha, sha);
        const allowed = [
          "audioSha",
          "audioDomain",
          "fileSha",
          "format",
          "durationMs",
          "sampleRate",
          "channels",
          "bitDepth",
          "bitrateKbps",
        ];
        assert(Object.keys(args.track).every((k) => allowed.includes(k)));
      }
    }
    assert(
      !init.body || !Buffer.from(init.body).includes("vault-only edit"),
      "A private edit was sent to the service.",
    );
  }

  // The concrete Worker keeps its deployed upstream allowlist. Only this
  // test process redirects those fixed destinations into the in-memory bridge.
  globalThis.fetch = async (url, init) => {
    const endpoint = new URL(url);
    if (endpoint.hostname === local) return native(url, init);
    try {
      assert(sdk);
      assert(
        [
          "https://trackselecta.com",
          "https://upbeat-cormorant-912.convex.site",
        ].includes(endpoint.origin),
      );
      assert(
        !endpoint.search &&
          !init.headers.cookie &&
          init.redirect === "error" &&
          init.credentials === "omit",
      );
      checkAccountRequest(endpoint, init);
      const r = await native(base + endpoint.pathname, init);
      if (endpoint.pathname === "/api/friends/vault/play") return r;
      if (endpoint.pathname === "/api/key/revoke" && r.ok) {
        const revoked = await native(base + "/api/key/context", {
          headers: init.headers,
        });
        assert.equal(revoked.status, 401, "A revoked tab retained access");
      }
      if (stale && endpoint.pathname === "/api/vault/download" && r.ok) {
        stale = false;
        const access = await r.json();
        access.fileSha = "0".repeat(64);
        return Response.json(access);
      }
      return new Response(
        (await r.text()).replaceAll(
          base,
          endpoint.pathname === "/api/mcp/connect" ? cloud : storageURL,
        ),
        {
          status: r.status,
        },
      );
    } catch (e) {
      failed = e;
      throw e;
    }
  };

  edge = await browser(join(out, "profile"), out, [
    "--mute-audio",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ]);
  const { call, evaluate } = edge.page;
  const { click, key, read, until } = controls(edge.page);
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.open=(url)=>{
      if(url!=="about:blank"||window.blockPopup)return null;
      const tab={document:{body:{}},opener:window,location:{replace(next){
        const target=new URL(next);
        window.accountPage=tab.opener===null ? target.origin+target.pathname+target.search : null;
      }}};
      return tab;
    }`,
  });
  await call("DOM.enable");
  async function see(expression, label, ms = 15000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (failed) throw failed;
      if (await evaluate("!!(" + expression + ")").catch(() => false)) return;
      await delay(120);
    }
    throw Error("Timed out waiting for " + label);
  }
  const element = (selector) =>
    "document.querySelector(" + JSON.stringify(selector) + ")";
  const button = (text) =>
    "[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.textContent.trim()===" +
    JSON.stringify(text) +
    ")";
  async function press(text) {
    await see(button(text), text);
    await evaluate(button(text) + ".click()");
  }
  async function practice() {
    await see(element("[data-id=practice-start]"), "practice");
    await click("[data-id=practice-start]");
    await see(element("#root .deck"), "desk", 30000);
    assert(!(await read("library")).songs.some((s) => s.id === sha));
    assert(
      await evaluate(
        "!JSON.stringify([localStorage,sessionStorage]).includes('sk_')",
      ),
    );
  }
  await call("Page.navigate", { url: origin + "/app" });
  await practice();
  await click("[data-id=library-beatport]");
  await see(
    element("dialog.vault [data-id=source-files]"),
    "Beatport purchases",
  );
  assert(
    await evaluate(
      element("dialog.vault") +
        ".textContent.includes('Beatport Streaming is currently unavailable')",
    ),
  );
  await click("dialog.vault .modalDismiss");
  await see("!" + element("dialog.vault"), "closed music source");
  await click("[data-id=menu-Library]");
  await click("[data-id=vault]");
  await see(
    element(sdk ? "[data-id=vault-sign-in]" : "[data-id=source-files]"),
    "browser cloud entry",
  );
  assert(
    !(await evaluate(
      "document.body.textContent.includes('Couldn’t open the Selecta account')",
    )),
  );
  await click("dialog.vault .modalDismiss");
  await see("!" + element("dialog.vault"), "closed cloud entry");
  if (!sdk) {
    assert(!(await evaluate("!!" + element("[data-id=library-cloud]"))));
    assert(!(await evaluate("!!" + element("[data-id=toggleCloud]"))));
    assert(!logs.length);
    console.log(
      "Public build opens the local desk with no Vault or account traffic.",
    );
    return;
  }
  await click("[data-id=toggleCloud]");
  await see(element(".cloudLibrary [data-id=vault-sign-in]"), "Cloud tab");
  assert(!(await evaluate("!!" + element("dialog[open]"))));
  await click("[data-id=toggleLibrary]");
  await see("!" + element(".cloudLibrary"), "return to local tracks");
  await click("[data-id=toggleCloud]");
  await see(element(".cloudLibrary [data-id=vault-sign-in]"), "reopen Cloud");
  await click("[data-id=toggleCloud]");
  await see("!" + element(".crate"), "fold Cloud");
  assert(!(await evaluate("!!" + element("dialog[open]"))));
  await click("[data-id=toggleLibrary]");
  await see(element("[data-id=library-cloud]"), "unfold local tracks");
  const requested = [
    "vault:read",
    "vault:write",
    "playlists:read",
    "library:read",
    "playlists:write",
    "library:write",
    "friends:read",
    "friends:write",
  ];
  async function login(who, write, sync = false) {
    if (!(await evaluate("!!" + element("dialog.vault"))))
      await click("[data-id=library-cloud]");
    await see(element("[data-id=vault-sign-in]:enabled"), "sign in");
    assert(!(await evaluate("!!" + element("[data-id=vault-write]"))));
    await evaluate("window.blockPopup=false;window.accountPage=null");
    await click("[data-id=vault-sign-in-mode]");
    await click("[data-id=vault-sign-in]");
    await see(element("[data-id=vault-code]"), "approval code");
    const link = new URL(await evaluate(element("dialog.vault a") + ".href"));
    assert.equal(
      link.origin + link.pathname,
      "https://trackselecta.com/connect",
    );
    assert.equal(
      await evaluate("window.accountPage"),
      "https://trackselecta.com/connect?method=google&flow=sign-in",
    );
    assert(!link.searchParams.has("request"));
    const scopes = sync
      ? requested
      : write
        ? ["vault:read", "vault:write"]
        : ["vault:read"];
    assert.deepEqual(offered.at(-1), requested);
    const approval = await native(base + "/bridge/as", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        who,
        kind: "mutation",
        name: "apiKeys:approveLogin",
        args: {
          code: await evaluate(
            element("[data-id=vault-code]") + ".textContent",
          ),
          token: new URLSearchParams(link.hash.slice(1)).get("request"),
          scopes,
        },
      }),
    });
    assert(approval.ok, "Test account could not approve the code.");
    await see(button("Refresh"), "account and folders");
    assert.equal(await evaluate("!!" + element("[data-id=vault-file]")), write);
  }
  await click("[data-id=library-cloud]");
  await see(element("[data-id=vault-sign-in]:enabled"), "sign in");
  await evaluate("window.blockPopup=true");
  await click("[data-id=vault-sign-up-mode]");
  await click("[data-id=vault-email]");
  await see(element("[data-id=vault-code]"), "approval code");
  assert.equal(
    await evaluate(element("dialog.vault a") + ".search"),
    "?method=email&flow=sign-up",
  );
  assert.equal(
    await evaluate(element("dialog.vault a") + ".textContent"),
    "Open Selecta",
  );
  await press("Cancel");
  await see(element("[data-id=vault-sign-in]:enabled"), "cancelled approval");
  assert(!logs.includes("account 200"));
  await login("first", true);
  const { root } = await call("DOM.getDocument", { depth: -1 });
  const { nodeId } = await call("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: "input[data-id=vault-file]",
  });
  await call("DOM.setFileInputFiles", { nodeId, files: [source] });
  await see(
    element("dialog.vault [role=status]") +
      ".textContent.includes('added to Library')",
    "private upload",
    25000,
  );
  assert.deepEqual(actions, ["ensureFolder", "start", "attach", "commit"]);
  await call("DOM.setFileInputFiles", { nodeId, files: [source] });
  await see(
    element("dialog.vault [role=status]") +
      ".textContent.includes('Already in Selecta private')",
    "retry without a second copy",
  );
  assert.deepEqual(storage, ["OPTIONS", "POST"]);
  assert((await read("library")).songs.some((s) => s.id === sha));
  console.log(
    "Approved one private upload, sent encrypted bytes once, opened the original locally.",
  );
  // An edit can live in the deck, sampler, playlist, or separate notes.
  // Check all of those live, then inspect what the desk really wrote.
  await click("[data-id=vault-load-1]");
  const edited = await until(
    "uploaded track loaded",
    (s) => s.view.board.decks[1].id === sha && s.view.board.decks[1].length > 0,
  );
  const deck = { id: sha, side: 1, rev: edited.view.board.decks[1].rev };
  const privateText = "vault-only edit";
  const marker = "mine-0123456789abcdef";
  await read("cues", { action: "note", id: sha, was: "", text: privateText });
  await read("cues", { ...deck, action: "memory" });
  await read("cues", {
    ...deck,
    action: "put",
    puts: [
      {
        key: marker,
        was: null,
        now: {
          at: 1000,
          end: 20000,
          memory: false,
          pad: null,
          name: privateText,
          art: null,
          note: privateText,
          hidden: false,
          hover: true,
        },
      },
    ],
  });
  await read("sample_open", { id: sha });
  await read("sample_edit", {
    index: 2,
    cut: { source: sha, start: 1000, end: 20000 },
    name: privateText,
    marker,
  });
  const list = await read("playlist", {
    action: "create",
    name: privateText,
    ids: [sha],
  });
  const live = (await read("library")).catalog;
  assert.equal(live.notes[sha].track, privateText);
  assert.equal(live.notes[sha].places[0].key, marker);
  assert.equal(live.notes[sha].on[marker].text, privateText);
  assert.equal(live.local[sha].cues.length, 1);
  assert(
    live.playlists.some(
      (l) => l.key === list.created && l.ids[0] === sha && l.rows.length === 1,
    ),
  );
  const saved = await evaluate(
    "new Promise((ok,fail)=>{const r=indexedDB.open('selecta-practice');r.onsuccess=()=>{const q=r.result.transaction('saved').objectStore('saved').get('catalog'); q.onsuccess=()=>{r.result.close(); ok(new TextDecoder().decode(q.result))};q.onerror=()=>fail()};r.onerror=()=>fail()})",
  );
  assert(
    saved &&
      !saved.includes(sha) &&
      !saved.includes(marker) &&
      !saved.includes(privateText),
    "Private audio edits leaked to IndexedDB",
  );
  await click("[data-id=menu-Library]");
  await click("[data-id=vault]");
  await press("Sign out");
  await press("Sign out and close decks");
  await practice();
  const restored = JSON.stringify(await read("library"));
  assert(
    !restored.includes(sha) &&
      !restored.includes(marker) &&
      !restored.includes(privateText),
  );
  assert(!JSON.stringify(await read("snapshot")).includes(privateText));
  console.log(
    "Sign-out cleared the temporary track, cue, note, marker-linked pad and playlist.",
  );
  await login("second", false);
  assert(!(await evaluate("!!" + element("[data-id=vault-folder]"))));
  assert(!(await evaluate("!!" + element("[data-id=vault-load-0]"))));
  await press("Sign out");
  await login("first", false);
  await click("[data-id=vault-folder]");
  await see(element("[data-id=vault-load-0]:enabled"), "own track");
  stale = true;
  await click("[data-id=vault-load-1]");
  await see(
    element("dialog.vault [role=status]") + ".textContent.includes('failed')",
    "stale download refused",
  );
  assert(!stale);
  assert(!(await read("library")).songs.some((s) => s.id === sha));
  assert.deepEqual(storage, ["OPTIONS", "POST"]);
  await evaluate("selectaCapture()");
  await click("[data-id=vault-load-1]");
  const loaded = await until("verified track loaded", (s) =>
    s.view.board.decks.some((d) => d.id === sha && d.length > 0),
  );
  assert.equal(
    loaded.view.board.decks[1].id,
    sha,
    "Load B must respect the requested deck when A is free.",
  );
  await click("[data-id=menu-Library]");
  await click("[data-id=vault]");
  await see(element("[data-id=vault-folder]:enabled"), "own folder");
  await click("[data-id=vault-folder]");
  await see(element("[data-id=vault-load-0]:enabled"), "own track");
  await click("[data-id=vault-load-0]");
  await until(
    "loaded on both decks",
    (s) => s.view.board.decks[0].id === sha && s.view.board.decks[0].length > 0,
  );
  await key("a");
  await delay(1200);
  assert(
    await evaluate(
      "selectaCaptured().then(({master})=>new Float32Array(master).some(x=>Math.abs(x)>.01))",
    ),
  );
  assert.deepEqual(storage, ["OPTIONS", "POST", "GET"]);
  const privateTracks = (await read("library")).catalog.private_tracks;
  assert(
    privateTracks.includes(sha),
    "Vault tracks should start private in rooms",
  );
  assert.equal(logs.filter((l) => l === "revoke 200").length, 2);
  console.log(
    "Sign-out cleared the desk. A second user saw no tracks. The owner loaded and played the verified file with read-only access.",
  );
  async function openAccount() {
    await click("[data-id=menu-Library]");
    await click("[data-id=vault]");
    await see(button("Sign out"), "signed in account");
  }
  async function restart() {
    if (!(await evaluate("!!" + element("dialog.vault")))) await openAccount();
    await press("Sign out");
    await press("Sign out and close decks");
    await practice();
  }
  async function synced() {
    await see(
      element("[data-id=cloud-status]") + "?.textContent==='Up to date'",
      "sync to finish",
      20000,
    ).catch(async (error) => {
      console.error(
        "Sync state",
        await evaluate(element("[data-id=cloud-status]") + "?.textContent"),
      );
      throw error;
    });
  }
  await key("a");
  await restart();
  await login("first", true, true);
  await synced();
  assert.deepEqual(
    storage,
    ["OPTIONS", "POST", "GET"],
    "Listing Vault tracks must not fetch audio",
  );
  assert((await read("library")).songs.some((song) => song.id === sha));
  await click("[data-id=cloud-pause]");
  await click("dialog.vault .modalDismiss");
  await see("!" + element("dialog.vault"), "closed account");
  const { created } = await read("playlist", {
    action: "create",
    name: "Browser set",
    ids: [sha],
  });
  assert(created.startsWith("mine-cloud-"));
  await delay(700);
  assert(!logs.some((row) => row.startsWith("create ")));
  await openAccount();
  await click("[data-id=cloud-pause]");
  await synced();
  assert(logs.includes("create 200"), "The paused edit should sync on resume");
  await click("dialog.vault .modalDismiss");
  const select = async () => {
    await see("!" + element("dialog.vault"), "closed account for playback");
    await read("control", {
      change: { side: 0, op: "select", id: sha, empty_only: true },
    });
    const s = await until(
      "on-demand cloud audio",
      (s) =>
        s.view.board.decks[0].id === sha && s.view.board.decks[0].length > 0,
    );
    return s.view.board.decks[0];
  };
  const start = await select();
  const marks = { ...start.marks, bpm: 128, grid: 1200 };
  await read("edit", { id: sha, side: 0, rev: start.rev, marks });
  const updated = (await read("snapshot")).view.board.decks[0];
  await read("cues", { id: sha, side: 0, rev: updated.rev, action: "memory" });
  await read("cues", { id: sha, action: "note", was: "", text: privateText });
  await read("playlist", {
    action: "rename",
    key: created,
    name: "Revised set",
  });
  await openAccount();
  await synced();
  assert(
    logs.includes("save-preparation 200"),
    "Grid and memory cue must sync",
  );
  assert(logs.includes("edit 200"), "The renamed playlist should sync");
  await restart();
  await login("first", true, true);
  await synced();
  const remote = (await read("library")).catalog.playlists.find(
    (l) => l.name === "Revised set",
  );
  assert.deepEqual(remote?.ids, [sha]);
  await click("dialog.vault .modalDismiss");
  const restoredDeck = await select();
  const copy = (await read("library")).catalog;
  assert.equal(restoredDeck.marks.bpm, 128);
  assert.equal(restoredDeck.marks.grid, 1200);
  assert.equal(copy.local[sha]?.cues.length, 1);
  assert(!JSON.stringify(copy).includes(privateText));
  await read("playlist", { action: "delete", key: remote.key });
  await openAccount();
  await synced();
  assert(logs.includes("trash 200"));
  await restart();
  await login("first", true, true);
  await synced();
  assert(
    !(await read("library")).catalog.playlists.some(
      (l) => l.name === "Revised set",
    ),
  );
  console.log(
    "Browser Cloud indexed without audio, paused and resumed a playlist edit, restored the beatgrid and cue in a new visit, and moved the playlist to trash.",
  );
  await checkFriends({
    base,
    native,
    fixture,
    storage,
    logs,
    restart,
    login,
    synced,
    click,
    press,
    button,
    see,
    element,
    evaluate,
    read,
    until,
    openAccount,
    sha,
  });
  if (failed) throw failed;
}

try {
  await run();
} catch (e) {
  // Never print browser logs, approval values or signed storage URLs.
  console.error("HTTP actions", logs, "private", actions, "storage", storage);
  const message = await edge?.page
    .evaluate(
      "document.querySelector('dialog.vault [role=status]')?.textContent",
    )
    .catch(() => null);
  if (message && !message.includes("sk_")) console.error(message);
  throw e;
} finally {
  clearTimeout(watchdog);
  globalThis.fetch = native;
  stop();
  // This run created the directory exclusively. Leave other checks alone.
  if (dirname(realpathSync(out)) === realpathSync(here))
    rmSync(out, { recursive: true, maxRetries: 10, retryDelay: 100 });
}
