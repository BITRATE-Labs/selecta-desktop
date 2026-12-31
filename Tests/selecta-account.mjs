// Run with Node 24 from the repository root. Uses the actual account window,
// track actions and playlist tree, with an in-memory Tauri substitute.
import assert from "node:assert/strict";
import { log } from "node:console";
import process from "node:process";
import { build } from "esbuild";
import { mkdtemp, writeFile, mkdir, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";

async function prepare(dir) {
  await mkdir(dir);
  await build({
    entryPoints: ["Tests/selecta/account-window.jsx"],
    outfile: join(dir, "main.js"),
    bundle: true,
    format: "esm",
    jsx: "automatic",
    loader: { ".svg": "dataurl" },
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "no-worklets",
        setup(b) {
          b.onResolve({ filter: /\?worker&url$/ }, ({ path }) => ({
            path,
            namespace: "worklet",
          }));
          b.onLoad({ filter: /.*/, namespace: "worklet" }, () => ({
            contents: "export default ''",
          }));
        },
      },
    ],
    alias: {
      "@tauri-apps/api/core": resolve("Tests/selecta/account-desk.mjs"),
    },
  });
  await writeFile(
    join(dir, "index.html"),
    '<!doctype html><html><head><meta charset="utf-8"/><link rel=stylesheet href="/main.css"><link rel="icon" href="data:,"></head><body><main></main><script type="module" src="/main.js"></script></body></html>',
  );
}
function drive({ page: { evaluate, shot, call }, logs }) {
  async function wait(expression) {
    for (let n = 0; n < 125; n++) {
      if (await evaluate(expression)) return;
      if (logs.some((line) => line.includes("Uncaught"))) break;
      await delay(80);
    }
    const view = await evaluate("document.body?.innerText");
    throw Error(
      expression +
        " " +
        view?.slice(0, 500) +
        " " +
        logs.slice(-3).join(" ").slice(0, 350),
    );
  }
  async function press(query) {
    await wait("!!" + query + " && !" + query + ".disabled");
    await evaluate(query + ".click()");
  }
  const click = (selector) =>
    press("document.querySelector(" + JSON.stringify(selector) + ")");
  return {
    shot: async (name) => {
      if (process.argv[2]) await shot(name);
    },
    call,
    wait,
    evaluate,
    click,
    select: (id) => click("[data-id=" + id + "]"),
    text: (label) =>
      press(
        "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===" +
          JSON.stringify(label) +
          ")",
      ),
  };
}
async function pickTrack({ select, evaluate, wait, shot, call }) {
  await select("track");
  await wait("!!document.querySelector('.trackOptions')");
  assert.equal(
    await evaluate("!!document.querySelector('[data-id=keep-tracks]')"),
    false,
  );
  await select("enable-account");
  await select("keep-tracks");
  await wait("!!document.querySelector('[data-id=selecta-connect]')");
  await shot("start");
  await select("selecta-connect");
  await wait(
    "document.querySelector('[data-id=selecta-code]')?.textContent==='TEST ONLY'",
  );
  assert.deepEqual(await evaluate("proof.reviewed"), []);
  assert.deepEqual(await evaluate("proof.actions"), []);
  await shot("code");
  await select("selecta-copy");
  await wait("proof.actions.length===1");
  assert.deepEqual(await evaluate("proof.actions"), ["copy"]);
  await evaluate("proof.denyCopy=true");
  await select("selecta-page");
  await wait("!!document.querySelector('[data-id=selecta-manual]')");
  assert.equal(await evaluate("proof.opened"), 0);
  await shot("manual");
  await select("selecta-manual");
  await wait("proof.opened===1");
  await select("selecta-cancel");
  await evaluate("proof.denyCopy=false");
  await select("selecta-connect");
  await wait("!!document.querySelector('[data-id=selecta-code]')");
  assert.equal(await evaluate("proof.opened"), 1);
  await call("Emulation.setDeviceMetricsOverride", {
    width: 350,
    height: 450,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await wait(
    "document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth",
  );
  await shot("narrow");
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await select("selecta-page");
  await wait("proof.opened===2");
  assert.deepEqual(await evaluate("proof.actions"), [
    "copy",
    "open",
    "copy",
    "open",
  ]);
  await shot("waiting");
  await evaluate(
    "proof.approved=true;window.dispatchEvent(new Event('selecta-account-return'))",
  );
  await wait(
    "proof.opened===2 && !!document.querySelector('[data-id=vault-ready]')",
  );
  assert.deepEqual(await evaluate("proof.reviewed"), [["ab".repeat(32)]]);
  assert.deepEqual(await evaluate("proof.kept"), []);
  await select("vault-keep");
  await wait("proof.kept.length===1");
  assert.deepEqual(await evaluate("proof.kept"), [["ab".repeat(32)]]);
  await evaluate(
    "document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}))",
  );
  await wait("!document.querySelector('dialog')");
  await evaluate("window.dispatchEvent(new Event('selecta-account-return'))");
  await delay(100);
  assert.ok(await evaluate("!document.querySelector('dialog')"));
}
async function listMenu({ wait, evaluate }) {
  await wait("!!document.querySelector('[data-list=mine-test]')");
  await evaluate(
    "document.querySelector('[data-list=mine-test]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:70,clientY:90}))",
  );
}
async function visitLibrary(ui) {
  const { select, wait, shot, call, evaluate } = ui;
  await select("cloud-playlists");
  await wait("!!document.querySelector('[data-id=selecta-allow]')");
  assert.match(
    await evaluate("document.querySelector('.allowMore').innerText"),
    /full access to your playlists\./,
  );
  await shot("allow");
  await select("selecta-allow");
  await wait("!!document.querySelector('[data-id=selecta-allow-cancel]')");
  assert.deepEqual(await evaluate("proof.allowing"), [["playlists:write"]]);
  await evaluate(
    "proof.allowed=true;window.dispatchEvent(new Event('selecta-account-return'))",
  );
  // The invitation to Ask has its own place on the desk.
  await wait("!document.querySelector('.allowMore')");
  await select("selecta-open-0");
  await wait("!!document.querySelector('[data-id=selecta-in-library]')");
  for (const [width, height] of [
    [1280, 800],
    [600, 610],
    [1280, 800],
  ]) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await wait(
      "document.querySelector('dialog').clientHeight >= innerHeight * .7 && document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth",
    );
    await shot("cloud-" + width);
  }
  await select("selecta-in-library");
  await wait(
    "!document.querySelector('dialog') && proof.openedPlaylist==='mine-test'",
  );
  await listMenu(ui);
  await select("review-cloud-playlist");
  await wait(
    "document.querySelector('.selTitle')?.textContent.includes('My playlist')",
  );
  assert.deepEqual(await evaluate("proof.grants"), []);
  assert.equal(await evaluate("proof.kept.length"), 1);
  await evaluate(
    "document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}))",
  );
  await wait("!document.querySelector('dialog')");
}
async function pickPlaylist(ui) {
  const { wait, select, evaluate } = ui;
  await listMenu(ui);
  await select("keep-list");
  await wait(
    "document.body.innerText.includes('Example set') && document.body.innerText.includes('Sync keeps the playlist order')",
  );
  await select("vault-cancel");
  assert.equal(await evaluate("proof.kept.length"), 1);
}
async function inviteLink({ select, text, wait, evaluate }) {
  await select("copy-playlist-link");
  await wait(
    "proof.copiedInvite && document.querySelector('.selInvite [role=status]')?.innerText==='Link copied'",
  );
  await evaluate("proof.denyCopy=true");
  await select("copy-playlist-link");
  await wait(
    "document.querySelector('.selInvite [role=status]')?.innerText.includes('Select and copy')",
  );
  await evaluate("proof.denyCopy=false");
  assert.ok(
    await evaluate(
      "document.querySelector('.selInvite input[readonly]')?.value==='SYNTHETIC INVITE'",
    ),
  );
  await text("Revoke unused links");
  await select("revoke-playlist-links");
  await wait(
    "document.querySelector('.selInvite [role=status]')?.innerText==='Unused links revoked' && !document.querySelector('.selInvite input')",
  );
  assert.deepEqual(await evaluate("proof.invites"), [
    ["create", "own", 7, "self"],
    ["create", "own", 7, "self"],
    ["revoke", "own", 7, "self"],
  ]);
}
async function share({ select, text, click, wait, evaluate }) {
  await select("selecta-friends");
  await text("Accept");
  await text("Shared playlists");
  await wait(
    "document.body.innerText.includes('Practice pair') && !document.body.innerText.includes('Someone else')",
  );
  await select("selecta-open-0");
  await wait("!!document.querySelector('.selTracks')");
  assert.equal(await evaluate("!!document.querySelector('.selShare')"), false);
  await select("selecta-owned");
  await select("selecta-open-0");
  await click(".selShare summary");
  await wait("document.querySelectorAll('.selShare option').length===2");
  await inviteLink({ select, text, wait, evaluate });
  await evaluate(
    "(()=>{const e=document.querySelector('.selShare select');e.value='demo-friend';e.dispatchEvent(new Event('change',{bubbles:true}))})()",
  );
  await select("share-viewer");
  await wait(
    "proof.grants.length===1 && !!document.querySelector('.selShare')",
  );
  await evaluate("document.querySelector('.selShare').open=true");
  await text("Remove…");
  await text("Remove access");
  await wait(
    "proof.grants.length===2 && !!document.querySelector('.selShare')",
  );
  assert.deepEqual(await evaluate("proof.grants"), [
    [true, "demo-friend", 7, "self"],
    [false, "demo-friend", 8, "self"],
  ]);
  await select("selecta-disconnect");
  await select("confirm-selecta-disconnect");
  await wait("!!document.querySelector('.selConnect')");
  assert.equal(
    await evaluate(
      "document.body.innerText.includes('Practice pair') || document.body.innerText.includes('Friend example')",
    ),
    false,
  );
  assert.deepEqual(await evaluate("proof.unexpected"), []);
}

const root = await realpath(tmpdir());
const temp = await mkdtemp(join(root, "selecta-account-"));
const site = join(temp, "site");
let server, edge;
try {
  await prepare(site);
  server = await serve(site);
  const shots = process.argv[2] ? resolve(process.argv[2]) : temp;
  await mkdir(shots, { recursive: true });
  edge = await browser(join(temp, "profile"), shots, [
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ]);
  await edge.page.call("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.addEventListener('error',e=>console.error(e.message))",
  });
  await edge.page.call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port,
  });
  const ui = drive(edge);
  await pickTrack(ui);
  await visitLibrary(ui);
  await pickPlaylist(ui);
  await share(ui);
  await ui.evaluate(
    "document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}))",
  );
  await ui.wait("!document.querySelector('dialog')");
  await ui.select("example-share");
  await ui.click(".shareInAccount summary");
  await ui.wait(
    "!!document.querySelector('.shareInAccount [data-id=selecta-connect]')",
  );
  await ui.select("selecta-connect");
  await ui.wait("!!document.querySelector('[data-id=sync-to-share]')");
  assert.deepEqual(await ui.evaluate("proof.sent"), []);
  await ui.select("sync-to-share");
  await ui.select("copy-playlist-link");
  await ui.wait("proof.invites.length===4");
  assert.deepEqual(await ui.evaluate("proof.sent"), [
    ["self", "mine-new", [], null],
  ]);
  assert.deepEqual(await ui.evaluate("proof.invites.at(-1)"), [
    "create",
    "invited",
    1,
    "self",
  ]);
  assert.deepEqual(await ui.evaluate("proof.unexpected"), []);
  assert.deepEqual(
    edge.logs.filter((message) => message.includes("Uncaught")),
    [],
  );
  log(
    "Account window passed track and playlist selection, sign-in, Friends, viewer access and sign-out.",
  );
} finally {
  edge?.close();
  server?.close();
  if (dirname(await realpath(temp)) === root)
    await rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 250,
    });
}
