// One press from the offer to the new version, in the real UI with a fake
// desk in headless Edge. Run `npm run build` first.
// Usage: node Tests/update-flow-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { updates } from "./fake-updates.mjs";

const { install, navigate, e, until, shot, dispose } = await openDesk("update");
const has = (q) => `!!document.querySelector(${JSON.stringify(q)})`;
const click = (q) => e(`document.querySelector(${JSON.stringify(q)}).click()`);
const text = (q) =>
  `(document.querySelector(${JSON.stringify(q)})?.innerText??"")`;
const flow = "dialog[open] [data-id=update-steps]";
const now = text(flow + " [data-step=restart]");
const pill = text("[data-id=title-update]");
const step = (name) =>
  `document.querySelector("${flow} [data-step=${name}]")?.dataset.state`;
const count = (action) => `updateCalls.filter(x=>x==="${action}").length`;
const cancel = "[data-id=update-cancel-flow]";
const play = (on) => e(`snap.view.board.decks[0].playing=${on};snap.token++`);
const start = async (query = "") => {
  await navigate("update=0&notify" + query);
  await until(has(".mixer"));
  if (!(await e(has("[data-id=update-now]")))) {
    await until(`!!${pill}`);
    await delay(400);
    if (!(await e(has("[data-id=update-now]"))))
      await click("[data-id=title-update]");
  }
  await until(has("[data-id=update-now]"));
};
const press = () => click("[data-id=update-now]");
const ready = "Update ready";
const restarted = async () => {
  await delay(2500);
  await until("window.restarted");
};

try {
  await install(mock + updates);

  // Every step in one window, with nothing else to press.
  await start("&summary=Faster%20start.%20Decks%20come%20back.");
  await shot("1-offer");
  await press();
  await until(has(flow) + "&&up.busy");
  await e("up.progress=43");
  await until(`${text(flow)}.includes("86 of 200 MB")`);
  assert.equal(await e(step("download")), "now");
  await shot("2-download");
  await e('step("check")');
  await until(`${step("check")}==="now"&&${step("download")}==="done"`);
  await shot("3-check");
  await e('step("install")');
  await until(`${step("install")}==="now"`);
  await shot("4-install");
  await e("finish()");
  await until(`${now}==="Restarting in 5"`);
  assert.equal(await e("!!window.restarted"), false);
  await until(`${now}==="Restarting in 3"`);
  await shot("5-countdown");
  await until("window.restarted");
  assert.equal(await e(count("prepare")), 1);

  // Restart now does not wait for the rest.
  await start("&ready");
  await press();
  await until(`${now}==="Restarting in 5"`);
  await click("[data-id=update-restart-now]");
  await until("window.restarted");
  assert.equal(await e(count("prepare")), 0);

  // Cancel in the download, while it installs and in the countdown.
  await start();
  await press();
  await until(`${step("download")}==="now"&&up.busy`);
  await click(cancel);
  await until(`!${has("dialog[open]")}&&!up.busy`);
  assert.equal(await e(pill), "Update 0.8.1");
  await click("[data-id=title-update]");
  await press();
  await until("up.busy");
  await e('step("install")');
  await click(cancel);
  await until(`${pill}.startsWith("${ready}")`);
  await click("[data-id=title-update]");
  await shot("6-kept-after-cancel");
  await press();
  await until("up.busy||up.pending");
  await e("window.finish?.()");
  await until(`${now}==="Restarting in 4"`);
  await click(cancel);
  await delay(5200);
  assert.equal(await e(`!!window.restarted||${has("dialog[open]")}`), false);
  assert.ok((await e(pill)).startsWith(ready));

  // Music holds the restart back, also when it starts in the countdown.
  await start("&playing");
  await press();
  await until("up.busy");
  await e("finish()");
  await until(`${now}==="Restarts when the music stops"`);
  await shot("7-waits-for-music");
  await click("dialog[open] [aria-label=Close]");
  await until(`!${has("dialog[open]")}`);
  assert.equal(
    await e('document.querySelector("[data-id=title-update]").dataset.hint'),
    "Restarts when the music stops",
  );
  await e("snap.view.board.decks.forEach(d=>d.playing=false);snap.token++");
  await until(`${now}==="Restarting in 4"`);
  await play(true);
  await until(`${now}==="Restarts when the music stops"`);
  await delay(5200);
  assert.equal(await e("!!window.restarted"), false);
  await play(false);
  await until(`${now}==="Restarting in 5"`);
  await restarted();

  // So does any recording, before and in the countdown.
  const kinds = [
    [
      "snap.record=[48000,true,true,false,0];snap.recordings={...snap.recordings,active:'take-1',automatic:false};snap.token++",
      "snap.record=null;snap.token++",
      "Restarts when the recording ends",
    ],
    [
      "snap.record=[48000,true,true,false,0];snap.recordings={...snap.recordings,active:'take-1',automatic:true};snap.token++",
      "snap.record=null;snap.token++",
      "Restarts when the recording ends",
    ],
  ];
  for (const [begin, end, hold] of kinds) {
    await start("&ready");
    await e(begin);
    await delay(300);
    await press();
    await until(`${now}===${JSON.stringify(hold)}`);
    await delay(5500);
    assert.equal(await e("!!window.restarted"), false, hold);
    await e(end);
    await until(`${now}.startsWith("Restarting in")`);
    await e(begin);
    await until(`${now}===${JSON.stringify(hold)}`);
    await delay(5500);
    assert.equal(await e("!!window.restarted"), false, "countdown, " + hold);
    await click(cancel);
  }

  // So does a live stream. The window hears of its own streams at once. One
  // that began elsewhere is refused by the desk at the last moment.
  await start("&ready&stream");
  await press();
  await until(`${now}==="Restarts when the stream ends"`);
  await delay(5500);
  assert.equal(await e("!!window.restarted"), false, "stream");
  await e("window.streamEnded=true");
  await until(`${now}.startsWith("Restarting in")`);
  await e("window.streamEnded=false");
  await delay(3000);
  await until(
    `${text(flow)}.includes("Restart failed: Stop the stream first")`,
  );
  assert.equal(await e("!!window.restarted"), false, "stream in the countdown");

  // A live stream keeps its bandwidth.
  await start("&stream");
  await press();
  await until(
    `${text(flow + " [data-step=download]")}.startsWith("Downloads when the stream ends")`,
  );
  await shot("8-waits-for-stream");
  assert.equal(await e(count("prepare")), 0);
  await e("window.streamEnded=true");
  await until("up.busy");
  await click(cancel);

  // A download the desk refuses while a room opens starts by itself later.
  await navigate("update=0&hold");
  await until("!!window.reveal");
  await e("window.roomOpens=true;reveal()");
  await until(count("download") + "===1");
  await delay(1000);
  assert.equal(await e("up.busy"), false);
  await e("window.roomOpens=false");
  await delay(9000); // The next try comes ten seconds after the first.
  await until(count("download") + "===2&&up.busy");

  // A failure names its step, and Try again goes all the way.
  await start();
  await press();
  await until("up.busy");
  await e('step("check");fail("Check failed: A file is damaged")');
  await until(has(flow + " [role=alert]"));
  await shot("9-failed-check");
  assert.equal(
    await e(text(flow + " [role=alert]")),
    "Check failed: A file is damaged",
  );
  assert.equal(await e("!!window.restarted"), false);
  await click("[data-id=update-again]");
  await until("up.busy");
  await e('window.refuseRestart="The recording could not be saved";finish()');
  await delay(2500);
  await until(`${text(flow)}.includes("Restart failed")`);
  await e("window.refuseRestart=undefined");
  await click("[data-id=update-again]");
  await restarted();

  console.log("Update flow: every step, cancel, wait and failure");
} finally {
  await dispose();
}
