// Opt in with node web/test/profile-browser.mjs after building the browser
// worklet. Runs the real desk against ephemeral storage and a local Vault stub.
import console from "node:console";
import { notePages } from "../../Scripts/note-pages.mjs";
import { controlColors } from "../../Scripts/control-colors.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";
import { browser, controls } from "../cdp.mjs";

const root = resolve("work");
mkdirSync(root, { recursive: true });
const temp = mkdtempSync(join(root, "profile-check-"));
let edge;
let revoked = 0;
const vault = {
  connect: () => ({
    userCode: randomUUID()
      .slice(0, 8)
      .toUpperCase()
      .replace(/^(.{4})/, "$1-"),
    token: randomUUID() + "." + randomUUID(),
  }),
  status: () => ({ status: "approved" }),
  account: () => ({ name: "Test account", write: false }),
  revoke: () => {
    revoked++;
    return {};
  },
};
const server = await createServer({
  configFile: false,
  root: resolve("web"),
  envFile: false,
  cacheDir: join(temp, "vite"),
  logLevel: "error",
  define: {
    "import.meta.env.VAULT_ENABLED": "true",
    "import.meta.env.VITE_SELECTA_HOSTED": '"0"',
  },
  resolve: { alias: { "@tauri-apps/api/core": resolve("web/src/tauri.ts") } },
  server: {
    host: "127.0.0.1",
    port: 0,
    hmr: false,
    fs: { allow: [resolve(".")] },
  },
  optimizeDeps: {
    noDiscovery: true,
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
    ],
  },
  css: { postcss: { plugins: [controlColors] } },
  plugins: [
    notePages,
    {
      name: "fixture",
      transformIndexHtml: (html) =>
        html.replace(
          "%SELECTA_CSP%",
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src blob:",
        ),
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (!req.url.startsWith("/api/vault/")) return next();
          const answer = vault[req.url.slice("/api/vault/".length)];
          res.setHeader("Content-Type", "application/json");
          res.statusCode = answer ? 200 : 404;
          res.end(JSON.stringify(answer?.() ?? {}));
        });
      },
    },
  ],
});
await server.listen();
const app =
  "http://127.0.0.1:" + server.httpServer.address().port + "/app.html";
async function waitFor(page, expr) {
  for (let i = 0; i < 400; i++) {
    const result = await page.evaluate(expr).catch(() => false);
    if (result) return result;
    await delay(50);
  }
  throw Error(
    "Timeout waiting for " +
      expr +
      " " +
      (await page.evaluate("document.body.innerText.slice(0,500)")),
  );
}
try {
  edge = await browser(join(temp, "profile"), temp, [
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ]);
  const page = edge.page,
    { call, evaluate: e } = page,
    { click, size, read, until } = controls(page);
  const wait = (expr) => waitFor(page, expr);
  const selector = (id) => '[data-id="' + id + '"]';
  const press = (id) => click(selector(id));
  const find = (id) =>
    "document.querySelector(" + JSON.stringify(selector(id)) + ")";
  async function open() {
    await wait("!!" + find("practice-start"));
    await press("practice-start");
    await wait('!!document.querySelector(".mixer")');
    return read("profiles", { action: "list" });
  }
  async function menu() {
    if (!(await e("!!" + find("menu-Profiles") + "?.offsetWidth")))
      await click(".menuTrigger");
    await press("menu-Profiles");
    await wait("!!" + find("profile-open-default"));
  }
  async function choose(id, name, playlists = false) {
    await menu();
    await press(id);
    await wait('!!document.querySelector(".profileForm")');
    if (name) {
      await click(".profileName input");
      await call("Input.insertText", { text: name });
    }
    if (playlists) await click(".profileForm input[type=checkbox]");
    await press("profile-confirm");
  }
  const signed = 'import("/src/vault-account.ts").then(v=>!!v.signedIn())';
  async function signIn() {
    await e(
      '(async()=>{await import("/src/vault.tsx"); const v=await import("/src/vault-account.ts");await v.signIn(()=>{},new AbortController().signal,false);return true;})()',
    );
    assert.equal(await e(signed), true);
  }
  // Executed inside the isolated tab. No real library or audio output.
  async function addSilence() {
    const bytes = new Uint8Array(48000 * 8 * 2 + 44);
    const d = new DataView(bytes.buffer);
    const text = (i, s) => bytes.set(new globalThis.TextEncoder().encode(s), i);
    text(0, "RIFF");
    d.setUint32(4, bytes.length - 8, true);
    text(8, "WAVEfmt ");
    d.setUint32(16, 16, true);
    d.setUint16(20, 1, true);
    d.setUint16(22, 1, true);
    d.setUint32(24, 48000, true);
    d.setUint32(28, 96000, true);
    d.setUint16(32, 2, true);
    d.setUint16(34, 16, true);
    text(36, "data");
    d.setUint32(40, bytes.length - 44, true);
    const root = await globalThis.navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("Synthetic", { create: true });
    const file = await dir.getFileHandle("fixture.wav", { create: true });
    const writer = await file.createWritable();
    await writer.write(bytes);
    await writer.close();
    const { importFolder } = await import("/src/music.ts");
    // The picker receives only this origin's private temporary directory.
    const original = globalThis.showDirectoryPicker;
    globalThis.showDirectoryPicker = async () => dir;
    try {
      return (await importFolder({})).errors;
    } finally {
      globalThis.showDirectoryPicker = original;
    }
  }
  async function editGrid(grid) {
    const id = (await read("library")).songs[0].id;
    await read("control", {
      change: { op: "select", value: 0, side: 0, id, rev: 0 },
    });
    const { view } = await until(
      "track load",
      (s) => s.view.board.decks[0].id === id && s.view.board.decks[0].length,
    );
    const { rev, marks } = view.board.decks[0];
    await read("edit", {
      side: 0,
      id,
      rev,
      marks: { ...marks, bpm: 128, grid },
    });
    return { side: 0, id, rev };
  }
  async function verify(grid, lists, theme) {
    const { songs, catalog } = await read("library");
    assert.equal(songs.length, 1);
    const [{ id, marks }] = songs;
    assert.equal(marks.grid, grid);
    assert.equal(catalog.local[id].cues.length, 1);
    assert.ok(catalog.private_tracks.includes(id));
    assert.deepEqual(
      catalog.playlists.map((p) => p.name),
      lists,
    );
    if (lists.length) assert.deepEqual(catalog.playlists[0].ids, [id, id]);
    assert.equal((await read("settings")).values["display.theme"], theme);
    assert.equal(await e(signed), false);
  }
  await size(1440, 900);
  await call("Page.navigate", { url: app });
  assert.equal((await open()).current, "default");
  assert.deepEqual(await e("(" + addSilence + ")()"), []);
  const deck = await editGrid(100);
  await read("cues", { ...deck, action: "memory" });
  await read("control", { change: { ...deck, op: "play", value: 1 } });
  await until("playing", (s) => s.view.board.decks[0].playing);
  await assert.rejects(
    read("profiles", { action: "create", name: "Busy" }),
    /Stop the decks/,
  );
  await read("control", { change: { ...deck, op: "pause", value: 0 } });
  await until("paused", (s) => !s.view.board.decks[0].playing);
  await read("playlist", {
    action: "create",
    name: "Local",
    ids: [deck.id, deck.id],
  });
  await read("privacy", { id: deck.id, private: true });
  await read("settings", { set: { "display.theme": "light" } });
  await signIn();
  await choose("profile-new", "Studio");
  const second = await open();
  assert.notEqual(second.current, "default");
  await verify(100, [], undefined);
  assert.equal(revoked, 1);
  await editGrid(480);
  await choose("profile-open-default");
  assert.equal((await open()).current, "default");
  await verify(480, ["Local"], "light");
  await signIn();
  await choose("profile-copy", "Backup", true);
  const copy = await open();
  assert.equal(copy.items.length, 3);
  assert.notEqual(copy.current, second.current);
  assert.notEqual(copy.current, "default");
  await verify(480, ["Local"], "light");
  assert.equal(revoked, 2);
  console.log(
    "Browser profiles passed with local grid, cues, privacy, playlists and sign-out.",
  );
} catch (error) {
  if (edge) console.error(edge.logs.slice(-8));
  throw error;
} finally {
  if (edge) edge.close();
  await server.close();
  if (dirname(temp) === root)
    rmSync(temp, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 200,
    });
}
