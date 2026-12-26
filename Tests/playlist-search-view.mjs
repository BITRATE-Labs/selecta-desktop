// Shared playlists and the playlist search in the real UI, with a fake
// backend in headless Edge. Run `npm run build` first.
// Usage: node Tests/playlist-search-view.mjs [png folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-lists-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
let edge;
let checks = 0;
const same = (...args) => (checks++, assert.deepEqual(...args));
const stop = () => edge?.close();
process.on("exit", stop);
try {
  edge = await browser(join(temp, "profile"), shots, [
    "--mute-audio",
    "--disable-gpu",
    "--edge-skip-compat-layer-relaunch",
  ]);
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  const size = (height) =>
    call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await size(900);
  const until = async (test) => {
    for (let n = 0; n < 400; n++) {
      if (await e(test)) return;
      await delay(40);
    }
    await shot("lists-timeout");
    throw Error("Timed out: " + test);
  };
  const settle = () =>
    e("new Promise(r=>requestAnimationFrame(()=>setTimeout(r)))");
  const codes = { ArrowUp: 38, ArrowDown: 40, Enter: 13, Escape: 27 };
  const key = async (name) => {
    const press = {
      key: name,
      code: name in codes ? name : "Key" + name.toUpperCase(),
      windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0),
      ...(name in codes ? {} : { text: name }),
    };
    await call("Input.dispatchKeyEvent", { type: "keyDown", ...press });
    await call("Input.dispatchKeyEvent", { type: "keyUp", ...press });
    await settle();
  };
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html${query}`,
    });
    await until(`!!document.querySelector("#sources-0 [data-source=all]")`);
  };
  const share = async () => {
    await e(`shareLists();joinRoom()`);
    await until(
      `!!document.querySelector("#sources-0 [data-source^='room:']")`,
    );
    await until(`document.querySelector("#sources-0").scrollHeight>0`);
    await delay(300);
  };
  const field = `document.querySelector("[data-id=list-search-0]")`;
  const rows = () =>
    e(`[...document.querySelectorAll("#sources-0 .sourceItem")].map(r=>
      (r.classList.contains("marked")?"> ":"")+r.textContent)`);
  const show = async (name) => {
    await e(
      `document.querySelector('#sources-0 .sourceRow [aria-label="${name}"]').click()`,
    );
    await settle();
  };
  const focused = () => e(`document.activeElement===${field}`);
  const chosen = () =>
    e(
      `document.querySelector('#sources-0 [data-source][aria-pressed="true"]')?.dataset.source`,
    );
  // What the pane shows, whichever source is in view.
  const playing = () =>
    e(`document.querySelector('[data-pane="0"]').dataset.roomSource`);
  const click = (selector) =>
    e(`document.querySelector(${JSON.stringify(selector)}).click()`);

  // A few lists: no field, only the icon.
  await open("?empty");
  same(await e(`!!${field}`), false);
  await click("[data-id=show-list-search-0]");
  await settle();
  same(await focused(), true);
  await key("Escape");
  same(await e(`!!${field}`), false);

  // Another DJ's tree, in their order, or a few rows of each.
  await open("?empty&shared=2");
  await share();
  const everything = [
    ...["AAlex9", "All tracks", "Zero hour", "After dark"],
    ...["FFriend4", "All tracks", "Zebra", "Openers"],
    ...["Folders", "My tracks"],
  ];
  same(await rows(), everything);
  await show("Alex");
  const tree = [
    ...["All tracks", "Zero hour", "After dark"],
    ...["Rekordbox", "Sets", "2026", "Peak time", "Openers"],
    ...["Closers", "Warm up", "Archive 0", "Crate 0", "Crate 1"],
  ];
  same(await rows(), tree);
  // The field came with the shared lists and did not take the keys.
  same(await focused(), false);
  await click('[data-source=\'room:["host","host-3"]\']');
  await until(
    `document.querySelectorAll("[data-room-source] [data-track]").length===4`,
  );
  same(
    await e(
      `[...document.querySelectorAll("[data-room-source] [data-track]")].map(r=>r.dataset.track[0])`,
    ),
    ["4", "2", "3", "1"],
  );
  // Tall enough to show both DJs.
  await size(1300);
  await delay(400);
  await shot("shared-tree");
  await size(900);
  await delay(200);

  // Type, step and open. No deck hears any of it.
  const quiet = () =>
    e(
      `sent.length+calls.filter(c=>/^(load|control|transport|cue|jump)/.test(c)).length`,
    );
  const before = await quiet();
  await e(`${field}.focus()`);
  for (const c of "open") await key(c);
  same(await rows(), ["> AOpenersAlex", "FOpenersFriend"]);
  await key("ArrowDown");
  same((await rows()).at(-1), "> FOpenersFriend");
  // What a screen reader gets: the marked button, with its DJ.
  const { nodes } = await call("Accessibility.getFullAXTree");
  const active = nodes
    .find((n) => n.role?.value === "searchbox" && n.value?.value === "open")
    .properties.find((p) => p.name === "activedescendant");
  const read = nodes.find(
    (n) => n.backendDOMNodeId === active.value.relatedNodes[0].backendDOMNodeId,
  );
  same([read.role.value, read.name.value], ["button", "Openers · Friend"]);
  // No name is cut short.
  const cut = () =>
    e(
      `[...document.querySelectorAll("#sources-0 .sourceItem [data-hint-clip]")].filter(n=>n.scrollWidth>n.clientWidth).map(n=>n.textContent)`,
    );
  same(await cut(), []);
  await shot("search");
  await key("Enter");
  same(await chosen(), 'room:["dj-2","dj-2-2"]');
  same(await focused(), true);
  await key("Enter");
  // The first Escape clears and goes back to Alex. The next leaves.
  await key("Escape");
  same(await rows(), tree);
  same([await focused(), await e(`${field}.value`)], [true, ""]);
  same(await playing(), 'room:["dj-2","dj-2-2"]');
  await key("Escape");
  same(await focused(), false);
  // By DJ, and by folder.
  await e(`${field}.focus()`);
  await call("Input.insertText", { text: "friend z" });
  await settle();
  same(await rows(), ["> FZebraFriend"]);
  await key("Escape");
  await call("Input.insertText", { text: "zzz" });
  await settle();
  same(await rows(), []);
  same(
    await e(`document.querySelector("#sources-0 .sourceNoMatch").textContent`),
    "No playlists found",
  );
  await key("Escape");
  await key("Escape");
  same(await quiet(), before);

  // An agent fills the field by name, reads the rows and opens the first.
  let asked = 0;
  const agent = async (route, input = {}) => {
    await e(
      `(()=>{window.agentSays=undefined;window.agentAsks=${JSON.stringify({ route, input: { level: "full", ...input } })};snap.agent_request=${++asked};snap.token++})()`,
    );
    await until("!!window.agentSays");
    const said = await e("window.agentSays");
    if (said.error) throw Error(said.error);
    return said.result;
  };
  await agent("act", {
    selector: "list-search-0",
    action: "set",
    value: "peak",
  });
  const listed = JSON.stringify(await agent("ui"));
  same(listed.includes("Peak time · Alex"), true);
  await agent("act", {
    selector: "list-search-0",
    action: "key",
    value: "Enter",
  });
  same(await chosen(), 'room:["host","host-3"]');
  await agent("act", {
    selector: "list-search-0",
    action: "key",
    value: "Escape",
  });
  same(await rows(), tree);

  // Five folders deep, each level still has its own indent.
  await open("?empty&shared=1&deep");
  await share();
  await show("Alex");
  same(
    await e(
      `[...document.querySelectorAll("#sources-0 .sourceItem")].filter(r=>/^(Sets|2026|Summer|Peak)$/.test(r.textContent)).map(r=>r.textContent+" "+parseFloat(r.style.paddingLeft)).slice(-4)`,
    ),
    ["Sets 8", "2026 16", "Summer 24", "Peak 32"],
  );
  await e(`${field}.focus()`);
  await call("Input.insertText", { text: "summer" });
  await settle();
  same(await cut(), []);
  await shot("deep");

  // Alex changes a playlist while you search. The marked list stays marked
  // until the whole new library is here.
  await open("?empty&shared=400");
  await share();
  await show("Alex");
  await until(
    `document.querySelector("#sources-0 .sourcesWindow").offsetHeight>400*22`,
  );
  await e(`${field}.focus()`);
  await call("Input.insertText", { text: "crate 39" });
  await settle();
  await key("ArrowDown");
  const marked = async () => (await rows()).filter((r) => r.startsWith("> "));
  same(await marked(), ["> ACrate 390Alex"]);
  const matches = await rows();
  const again = async (count, gone = "") => {
    await e(`pages=${count};shareLists(${JSON.stringify(gone)})`);
    await until(count < 99 ? "pages===0" : "lent.length===0");
    await delay(100);
  };
  await again(3);
  same(await rows(), matches);
  await e("pages=99");
  await until("lent.length===0");
  await delay(100);
  same(await rows(), matches);
  // It is really gone: nothing is marked and Enter opens nothing else.
  await again(99, "Crate 390");
  same(await marked(), []);
  same(await e(`${field}.hasAttribute("aria-activedescendant")`), false);
  const kept = await chosen();
  await key("Enter");
  same(await chosen(), kept);
  await key("ArrowDown");
  same(await marked(), ["> ACrate 39Alex"]);

  // 5,000 shared lists, scrolled: the field stays in view.
  await open("?empty&library=60&shared=5000");
  await share();
  await show("Alex");
  await until(
    `document.querySelector("#sources-0 .sourcesWindow").offsetHeight>5000*22`,
  );
  same(
    await e(
      `(()=>{const n=document.querySelector("#sources-0");n.scrollTop=40000;const a=n.getBoundingClientRect(),b=${field}.getBoundingClientRect();return b.top>=a.top&&b.bottom<a.top+55})()`,
    ),
    true,
  );
  await settle();
  await e(`${field}.focus()`);
  const ms = [];
  for (const c of "crate 4321") {
    ms.push(
      await e(
        `new Promise(r=>{const i=${field},t=performance.now();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,i.value+${JSON.stringify(c)});i.dispatchEvent(new Event("input",{bubbles:true}));requestAnimationFrame(()=>setTimeout(()=>r(performance.now()-t)))})`,
      ),
    );
  }
  const found = await rows();
  same(found, ["> ACrate 4321Alex"]);
  await shot("search-5000");
  await key("Enter");
  await key("Escape");
  same(await playing(), 'room:["host","host-4328"]');
  console.log(
    `${checks} checks. 5,000 lists: slowest key ${Math.max(...ms).toFixed(0)} ms, median ${ms.sort((a, b) => a - b)[ms.length >> 1].toFixed(0)} ms`,
  );
  same(
    edge.logs.filter((l) => /exception|Error:/.test(l)),
    [],
  );
  console.log("PASS", shots);
} finally {
  stop();
  server.close();
  server.closeAllConnections();
}
