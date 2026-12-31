// Exercise the launch path and Help on the built desk with a disposable profile.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
import { updates } from "./fake-updates.mjs";

const temp = mkdtempSync(join(tmpdir(), "selecta-notes-"));
console.log("Screenshots in", temp);
const outDir = join(temp, "dist");
const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url)),
).version;
const next = version.replace(/\d+$/, (n) => String(Number(n) + 1));
process.env.VITE_SELECTA_POSTHOG_REGION = "us";
process.env.VITE_SELECTA_POSTHOG_TOKEN = "phc_fakeprojectTEST123";
await build({ logLevel: "error", build: { outDir } });

const state = `{
const version = ${JSON.stringify(version)};
const old = { fields:["artist","key","bpm","plays"], numbers:true };
const skipped = ask.has("skipped") ? "0.7.12" : "0.8.0";
const state = window.noteFixture = {
  version, values: {
    "record.performance":ask.has("performance"),
    "room.startup":JSON.parse(localStorage.getItem("selecta-startup-room-v1") || "null"),
    "display.textSize":Number(ask.get("text") || 100)
  }, defaults: {"midi.jog_media":true},
  about: {
    done:ask.has("master")?[]:["master-dynamics-v1"],
    from: ask.has("new") ? null : skipped,
    shown: ask.has("seen") || ask.has("new") ? version : skipped,
    told: ask.has("new") ? [] : [
      {id:"0.8.1-columns",old:{"browse.columns@0":old}},
      {id:"0.8.1-jog-media",old:{"midi.jog_media":false},changed:ask.has("changed")},
    ],
    by:{},seen:{},touched:[],
  }
};
window.acks=0;
window.masterChoices=[];
let failOnce=ask.has("failMaster");
if(ask.has("inroom")) joinRoom();
if(ask.has("recording")) snap.record=[48000,true,true,false,0];
if(ask.has("hideOffer")) localStorage.setItem("selecta-update-ask","off");
localStorage.setItem("selecta-desktop.performance",ask.has("performance") ? "1" : "0");
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async (cmd,a)=>{
  const op=a?.req;
  if(op?.cmd==="settings"){
    if(op.master){
      if(failOnce){failOnce=false;throw new Error("busy")}
      window.masterChoices.push(op.master);
      state.about.done.push("master-dynamics-v1");
    }
    if(op.shown){state.about.shown=version;window.acks++}
    if(op.set)Object.assign(state.values,op.set);
    return structuredClone(state);
  }
  if(op?.cmd==="midi_options" && op.settings.jog_media===false) {
    window.restored=true;
    state.values["midi.jog_media"]=false;
  }
  return original(cmd,a);
};
}`;
const server = await serve(outDir);
let edge;
try {
  edge = await browser(join(temp, "profile"), temp, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: "localStorage.clear();" + mock + state + updates,
  });
  const size = async (width, height) => {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(150);
  };
  const wait = async (test) => {
    for (let n = 0; n < 80; n++) {
      if (await e(test)) return;
      await delay(100);
    }
    await shot("timeout");
    throw Error("Timed out waiting for " + test + " " + edge.logs.slice(-3));
  };
  const open = async (query) => {
    await call("Page.navigate", {
      url:
        "http://127.0.0.1:" +
        server.address().port +
        "/index.html?" +
        query +
        "&current=" +
        version +
        "&newer=" +
        next,
    });
    await wait('!!document.querySelector(".mixer")');
    await delay(650);
  };
  const hasNotes = '!!document.querySelector("dialog[open] .updateNotes")';
  const click = async (selector) => {
    const el = "document.querySelector(" + JSON.stringify(selector) + ")";
    await wait("!!" + el);
    await e(el + ".click()");
    await delay(100);
  };

  await size(1280, 800);
  await open("skipped");
  await wait(hasNotes + " && acks===1");
  assert.equal(await e('!!document.querySelector(".noteMaster")'), false);
  assert.deepEqual(
    await e(
      '[...document.querySelectorAll(".noteVersion > h3")].map(x=>x.textContent).slice(-2)',
    ),
    ["0.8.1", "0.8.0"],
  );
  assert.equal(
    await e('document.querySelectorAll(".noteChange button").length'),
    2,
  );
  await shot("notes");
  await e(
    'document.querySelector(".notePictures").scrollIntoView({block:"center"})',
  );
  await delay(150);
  await shot("stems");
  assert.equal(
    await e(
      '(()=>{const [a,b]=document.querySelectorAll(".notePictures img");return a.naturalWidth>0 && b.naturalWidth>0 && a.offsetTop===b.offsetTop})()',
    ),
    true,
  );
  await e('document.querySelector(".updateNotes").scrollTop=0');
  await click(".noteChange:last-child button");
  await wait(
    "!!window.restored && document.querySelectorAll('.noteChange button').length===1",
  );
  await click(".noteChange button");
  await wait("!!noteFixture.values['browse.columns@0']");
  assert.deepEqual(await e('noteFixture.values["browse.columns@0"].fields'), [
    "artist",
    "key",
    "bpm",
    "plays",
  ]);
  await click("[data-id=notes-close]");
  assert.equal(await e(hasNotes), false);
  await click("[data-id=menu-Help]");
  await click("[data-id=whats-new]");
  await wait(hasNotes);
  assert.equal(await e('document.querySelectorAll(".noteVersion").length'), 1);
  assert.equal(
    await e('document.querySelectorAll(".updateNotes details").length>0'),
    true,
  );
  assert.equal(await e("acks"), 1);
  assert.equal(
    await e('document.querySelectorAll(".noteChange button").length'),
    0,
  );
  await click("[data-id=notes-close]");

  // The version is a shortcut even after the first reading. A newly
  // available setup step never replaces the installed release's notes.
  await click("[data-id=title-version]");
  await wait(hasNotes);
  assert.equal(
    await e('document.querySelector(".noteVersion h3").textContent'),
    version,
  );
  assert.equal(await e("acks"), 1);
  await click("[data-id=notes-close]");
  await open("features");
  await wait(hasNotes + " && acks===1");
  assert.equal(await e('document.querySelectorAll("dialog[open]").length'), 1);
  await click("[data-id=notes-setup]");
  await wait('!!document.querySelector("[data-id=feature-vault]")');
  await click("[data-id=feature-choose]");
  assert.equal(await e('!!document.querySelector("dialog[open]")'), false);
  await open("seen&features");
  await wait('!!document.querySelector("[data-id=feature-vault]")');
  assert.equal(await e("acks"), 0);
  await click("[data-id=feature-later]");

  await size(768, 680);
  await open("master&text=125");
  await wait(hasNotes + " && acks===1");
  await click(".noteMaster summary");
  assert.equal(
    await e(
      'document.querySelector(".noteMaster").scrollWidth<=document.querySelector(".noteMaster").clientWidth',
    ),
    true,
  );
  await shot("master-offer");
  await click("[data-id=notes-close]");
  assert.deepEqual(await e("masterChoices"), []);
  await click("[data-id=title-version]");
  await click("[data-id=master-keep]");
  await wait(
    'document.querySelector(".noteMaster")?.innerText.includes("kept")',
  );
  assert.deepEqual(await e("masterChoices"), ["keep"]);
  await click("[data-id=notes-close]");
  await click("[data-id=title-version]");
  await wait(hasNotes);
  assert.equal(await e('!!document.querySelector(".noteMaster")'), false);

  // Reading and applying are separate. A dismissed offer is still in Help,
  // but it doesn't ask again on every launch.
  await open("master&seen&failMaster");
  assert.equal(await e(hasNotes), false);
  await click("[data-id=title-version]");
  await click("[data-id=master-use]");
  await wait('!!document.querySelector(".noteMaster [role=alert]")');
  assert.deepEqual(await e("masterChoices"), []);
  await click("[data-id=master-use]");
  await wait(
    'document.querySelector(".noteMaster")?.innerText.includes("now uses")',
  );
  assert.deepEqual(await e("masterChoices"), ["use"]);
  for (const mode of ["inroom", "recording", "update=41&stream&later"]) {
    await open("master&" + mode);
    assert.equal(await e(hasNotes), false, mode);
    await click("[data-id=title-version]");
    await wait('document.querySelector("[data-id=master-use]")?.disabled');
    await click("[data-id=master-use]");
    assert.deepEqual(await e("masterChoices"), [], mode);
  }
  await open("changed&text=125");
  await wait(hasNotes);
  assert.equal(
    await e('document.querySelectorAll(".noteChange button").length'),
    1,
  );
  assert.equal(
    await e(
      '(()=>{const n=document.querySelector(".updateNotes");return n.scrollWidth<=n.clientWidth})()',
    ),
    true,
  );
  await shot("narrow");
  await size(1280, 800);
  for (const reason of [
    "playing",
    "recording",
    "inroom",
    "startroom&empty",
    "performance",
    "new",
    "seen",
  ]) {
    await open(reason);
    assert.equal(await e(hasNotes), false, reason);
    await e(
      "snap.view.board.decks.forEach(d=>d.playing=false);snap.record=null;snap.token++",
    );
    await delay(200);
    assert.equal(await e("acks"), 0, reason);
  }

  // Consent comes first. An offer can download before it opens. Dismissing
  // the offer leaves the installed version's notes to open on their own.
  const offer =
    '!!document.querySelector("dialog[open] [data-id=update-offer]")';
  // A restored live window may have silent decks. Do not interrupt its
  // broadcast, even when the last download finished before this reload.
  await open("update=41&stream&holdStream");
  await wait("up.checked && !!window.finishStreamCheck");
  await delay(160);
  assert.equal(await e(offer), false);
  assert.equal(await e("up.busy"), false);
  await e("finishStreamCheck()");
  await delay(160);
  assert.equal(await e(offer), false);
  assert.equal(await e("up.busy"), false);
  await click("[data-id=title-update]");
  await wait(offer);
  await wait('document.querySelector("[data-id=update-now]")?.disabled');
  assert.match(
    await e('document.querySelector("[data-id=update-offer]").innerText'),
    /Stop the stream/,
  );
  await e("window.streamEnded=true");
  await wait("up.busy");
  await e("finish()");
  await wait('!document.querySelector("[data-id=update-now]")?.disabled');
  assert.equal(await e("!!window.restarted"), false);

  await open("update=42&stream&ready");
  await wait("up.checked && up.pending");
  await click("[data-id=title-update]");
  await wait(offer);
  await wait('document.querySelector("[data-id=update-now]")?.disabled');
  assert.match(
    await e('document.querySelector("[data-id=update-offer]").innerText'),
    /Stop the stream/,
  );
  await e("window.streamEnded=true");
  await wait('!document.querySelector("[data-id=update-now]")?.disabled');
  assert.equal(await e("!!window.restarted"), false);

  await open("usage&update=44&holdUsage");
  await wait("up.busy && !!window.finishUsage");
  assert.equal(await e('!!document.querySelector("dialog[open]")'), false);
  await e("finishUsage()");
  await click("[data-id=usage-seen]");
  await wait(offer);
  assert.equal(await e("acks"), 0);
  await e(
    '[...document.querySelectorAll("[data-id=update-offer] button")].find(b=>b.textContent==="Not now").click()',
  );
  await wait(hasNotes + " && acks===1");
  assert.equal(await e('document.querySelectorAll("dialog[open]").length'), 1);

  // A fresh release arrives while the notes are open. Neither discovery
  // nor completing the transfer may replace the dialog or trigger another.
  await open("update=48&later");
  await wait(hasNotes);
  await e("advance()");
  await wait(
    'document.querySelector("[data-id=title-update]")?.innerText==="Downloading 48%"',
  );
  assert.equal(await e(hasNotes), true);
  await e("finish()");
  await wait(
    'document.querySelector("[data-id=title-update]")?.innerText.startsWith("Update ready")',
  );
  assert.equal(await e(hasNotes), true);
  await click("[data-id=notes-close]");
  assert.equal(await e(offer), false);
  await click("[data-id=title-update]");
  await wait(offer);
  assert.equal(await e("!!window.restarted"), false);

  // The installed notes work offline. A delayed answer belongs in the
  // title bar once those notes are on screen.
  await open("update=29&hold");
  await wait("!!window.reveal");
  await wait(hasNotes + " && acks===1");
  await e("reveal()");
  await wait(
    'document.querySelector("[data-id=title-update]")?.innerText==="Downloading 29%"',
  );
  assert.equal(await e(hasNotes), true);
  assert.equal(await e(offer), false);
  await click("[data-id=notes-close]");
  assert.equal(await e(offer), false);

  // No interruption if the DJ moved on while the startup lookup was slow.
  await open("update=27&hold&hideOffer");
  await wait("!!window.reveal");
  await e('window.dispatchEvent(new Event("blur"));reveal()');
  await wait("up.busy");
  await delay(350);
  assert.equal(
    await e('!!document.querySelector("dialog[open]") || !!acks'),
    false,
  );
  assert.deepEqual(edge.logs, []);
  console.log(
    "Passed launch, Help, missed versions, pictures, changed settings, Undo and quiet starts.",
  );
} finally {
  edge?.close();
  server.close();
}
