// The library tree of a new profile that linked a large library by itself:
// 16,000 tracks in 700 folders, 600 playlists. Headless Edge, fake backend.
// Run `npm run build` first.
// Usage: node Tests/calm-tree-view.mjs [png folder] [site] [--shots]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const args = process.argv.slice(2).filter((a) => a !== "--shots");
const only = process.argv.includes("--shots");
const suite = viewFixture("calm", args[0]);
const server = await suite.serve(args[1]);
let edge;
let checks = 0;
const same = (...values) => (checks++, assert.deepEqual(...values));
const stop = () => edge?.close();
process.on("exit", stop);
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, mock);
  const until = async (test) => {
    for (let n = 0; n < 250; n++) {
      if (await e(test)) return;
      await delay(40);
    }
    await shot("calm-timeout");
    console.log(edge.logs.slice(0, 3).join("\n").slice(0, 1500));
    throw Error("Timed out: " + test);
  };
  const before = async (source) => {
    const added = await call("Page.addScriptToEvaluateOnNewDocument", {
      source,
    });
    return () => call("Page.removeScriptToEvaluateOnNewDocument", added);
  };
  const open = async (query, profile = "new") => {
    // The old page saves its panes on the way out, so clear them on the way in.
    const undo = await before(
      profile === "new"
        ? `localStorage.removeItem("selecta-desktop.browser.2")`
        : "",
    );
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty&linked${query}`,
    });
    await until(`document.querySelectorAll("[data-track]").length>3`);
    await undo();
    await delay(600);
  };
  // The rows from the heading in view on, without those under it.
  const seen = `(()=>{const n=document.querySelector("#sources-0"),end=n.getBoundingClientRect().bottom;
    return [...n.querySelectorAll(".sourceItem")].filter(r=>{const b=r.getBoundingClientRect(),y=b.y+b.height/2;
      return y>=end||r.contains(document.elementFromPoint(b.x+b.width/2,y))})})()`;
  const rows = () =>
    e(`${seen}.map(r=>{
      const f=r.querySelector("[aria-expanded]");
      return (f?f.getAttribute("aria-expanded")==="true"?"v ":"> ":"")+r.textContent})`);
  const fold = async (key) => {
    await e(
      `document.querySelector("#sources-0 [data-fold="+${JSON.stringify(JSON.stringify(key))}+"]").click()`,
    );
    await delay(100);
  };
  const show = async (key) => {
    await e(
      `document.querySelector('#sources-0 .sourceRow [data-pick="${key}"]').click()`,
    );
    // A source change animates the rows beneath the pinned source bar.
    // Wait until hit testing sees their final positions.
    await until(
      `document.querySelector('#sources-0 [data-pick="${key}"][aria-pressed="true"]') &&
        !document.querySelector("#sources-0 .sourcesWindow").parentElement.getAnimations().length`,
    );
  };
  const branch = async (name) => {
    await e(
      `[...document.querySelectorAll("#sources-0 .sourceBranch")].find(b=>b.textContent===${JSON.stringify(name)}).click()`,
    );
    await delay(150);
  };
  const pick = async (key) => {
    await e(
      `[...document.querySelectorAll("#sources-0 [data-source]")].find(b=>b.dataset.source===${JSON.stringify(key)}).click()`,
    );
    await delay(300);
  };
  const names = () =>
    e(
      `[...document.querySelectorAll("[data-pane='0'] [data-track]")].map(r=>r.textContent)`,
    );

  if (only) {
    await open("");
    await shot("new-profile");
    await e(`document.querySelector("#sources-0").scrollTop=1e7`);
    await delay(300);
    await shot("new-profile-folders");
    await open("&own");
    await e(`document.querySelector("#sources-0").scrollTop=1e7`);
    await delay(300);
    await shot("own-folder");
  } else {
    // A new profile: own playlists, one closed library, no foreign folders.
    await open("&clean");
    const closed = [
      "v Selecta2",
      "Friday night",
      "Warm up",
      "v Rekordbox600",
      "All Rekordbox",
      ...Array.from({ length: 10 }, (_, i) => "> Year " + i),
      "> History",
    ];
    same(await rows(), closed);
    await shot("new-profile");

    // The search looks inside closed folders, and they stay closed.
    const type = async (text) => {
      await e(
        `(()=>{const i=document.querySelector("[data-id=list-search-0]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))})()`,
      );
      await delay(150);
    };
    await type("set 57");
    same((await rows()).slice(0, 2), ["Set 57Rekordbox", "Set 570Rekordbox"]);
    await type("");
    same(await rows(), closed);

    // An open folder is remembered.
    await show("xml");
    await branch("Year 0");
    same((await rows()).slice(2, 4), ["v Year 0", "> Month 0"]);
    await delay(300);
    await open("&clean", "kept");
    same((await rows()).slice(5, 7), ["v Year 0", "> Month 0"]);
    await branch("Year 0");
    await delay(300);
    await open("&clean", "kept");
    same(await rows(), closed);

    // Ctrl+K opens the library and the folders around the playlist.
    const key = async (name, code, modifiers = 0) => {
      const press = { key: name, code, modifiers };
      const windowsVirtualKeyCode = name === "Enter" ? 13 : 75;
      await call("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        windowsVirtualKeyCode,
        ...press,
      });
      await call("Input.dispatchKeyEvent", {
        type: "keyUp",
        windowsVirtualKeyCode,
        ...press,
      });
    };
    await key("k", "KeyK", 2);
    await until(`document.activeElement?.dataset.id==="quick-find"`);
    await call("Input.insertText", { text: "Set 433" });
    await delay(200);
    await key("Enter", "Enter");
    await until(
      `document.querySelector('#sources-0 [data-source][aria-pressed="true"]')?.textContent==="Set 433"`,
    );
    const around = (await rows()).filter((r) => /^v (Year|Month)/.test(r));
    same(around, ["v Year 7", "v Month 1"]);

    // A controller's knob gets in too: a press opens a folder.
    await open("&clean");
    const knob = async (op, value = 1) => {
      await e(
        `void(snap.navigation=[${JSON.stringify({ op, side: 0, value })}])`,
      );
      await until("!snap.navigation");
      await delay(100);
    };
    const on = () =>
      e(
        `document.querySelector('#sources-0 [data-source][aria-pressed="true"]').textContent`,
      );
    await knob("backview");
    for (let i = 0; i < 3; i++) await knob("browse");
    same(await on(), "Warm up");
    await knob("browse", 3);
    await knob("load");
    await knob("browse");
    await knob("load");
    await knob("browse");
    same(await on(), "Set 0");

    // The DJ's own folders are closed branches. Two with one name differ.
    await open("&own&clean");
    await show("paths");
    same(await rows(), [
      ...["v Folders", "My tracks", "> Crates · Backup", "> Crates · D:"],
      "> History",
    ]);
    await fold("D:\\Crates");
    same((await rows()).slice(3), [
      "v Crates · D:",
      ...[0, 1, 2, 3, 4, 5].map((n) => "> Style " + n),
      "> History",
    ]);
    await fold("D:\\Crates\\Style 2");
    same((await rows()).slice(6, 12), [
      "v Style 2",
      "Release 2",
      "Release 8",
      "Release 14",
      "Release 20",
      "Release 26",
    ]);
    await pick("D:\\Crates\\Style 2\\Release 8");
    await e(`document.querySelector("#sources-0").scrollTop=1e7`);
    await delay(200);
    await shot("own-folder");
    same((await names())[0].includes("Track 00008"), true);
    // A folder shows what is in its subfolders too.
    await pick("D:\\Crates\\Style 2");
    same((await names())[0].includes("Track 00002"), true);
    // Dropped files are under My tracks.
    await pick("local");
    await e(
      `(()=>{const i=document.querySelector("[data-pane='0'] input[aria-label=Search]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,"dropped");i.dispatchEvent(new Event("input",{bubbles:true}))})()`,
    );
    await until(
      `document.querySelectorAll("[data-pane='0'] [data-track]").length===3`,
    );
    checks++;

    // A profile from before keeps its open library.
    await e(`(()=>{const k="selecta-desktop.browser.2",v=JSON.parse(localStorage[k]);
      for(const p of v.panes){delete p.calm;delete p.folds;p.search="";p.source="F:\\\\Archive\\\\Label 7\\\\Release 7"}
      window.old=JSON.stringify(v)})()`);
    const old = await e("window.old");
    const undo = await before(
      `localStorage.removeItem("selecta-desktop.browser.2.state");localStorage.setItem("selecta-desktop.browser.2",${JSON.stringify(old)})`,
    );
    await open("&clean", "kept");
    await show("xml");
    same((await rows()).slice(1, 5), [
      "All Rekordbox",
      "v Year 0",
      "v Month 0",
      "Set 0",
    ]);
    // Its pane was on a folder that is no longer listed.
    same((await names())[0].includes("Track 00007"), true);
    await undo();
  }
  same(
    edge.logs.filter((l) => /exception|Error:/.test(l)),
    [],
  );
  console.log(checks + " checks passed. Pictures: " + suite.shots);
} finally {
  stop();
  server.close();
  server.closeAllConnections();
}
