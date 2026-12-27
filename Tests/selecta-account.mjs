// Run with Node 24 from the repository root. Uses the actual account window,
// track actions and playlist tree, with an in-memory Tauri substitute.
import assert from "node:assert/strict";
import { log } from "node:console";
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
function drive({ page: { evaluate }, logs }) {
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
async function pickTrack({ select, evaluate, wait }) {
  await select("track");
  await wait("!!document.querySelector('.trackOptions')");
  assert.equal(
    await evaluate("!!document.querySelector('[data-id=keep-tracks]')"),
    false,
  );
  await select("enable-account");
  await select("keep-tracks");
  await select("selecta-connect");
  await wait(
    "document.querySelector('[data-id=selecta-code]')?.textContent==='TEST ONLY'",
  );
  assert.deepEqual(await evaluate("proof.reviewed"), []);
  await select("selecta-cancel");
  await select("selecta-connect");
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
}
async function pickPlaylist({ wait, select, evaluate }) {
  await wait("!!document.querySelector('[data-list=mine-test]')");
  await evaluate(
    "document.querySelector('[data-list=mine-test]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:70,clientY:90}))",
  );
  await select("keep-list");
  await wait(
    "document.body.innerText.includes('Example set') && document.body.innerText.includes('Sync keeps the playlist order')",
  );
  await select("vault-cancel");
  assert.equal(await evaluate("proof.kept.length"), 1);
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
  edge = await browser(join(temp, "profile"), temp, [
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
  await pickPlaylist(ui);
  await share(ui);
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
