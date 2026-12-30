// The fake bridge never contacts Discord. Native framing is exercised separately.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, call, e, shot, until, install, dispose } =
  await openDesk("discord-activity");
const row = "document.querySelector('[data-id=\"discord.activity\"]')";
const modes = row + '?.querySelectorAll("button[aria-pressed]")';
async function settings() {
  for (const type of ["keyDown", "keyUp"]) {
    await call("Input.dispatchKeyEvent", {
      type,
      key: ",",
      code: "Comma",
      modifiers: 2,
      windowsVirtualKeyCode: 188,
    });
  }
  const tab = 'document.querySelector("[data-id=settings-privacy]")';
  await until("!!" + tab);
  await e(tab + ".click()");
  await until(modes + "?.length===3");
}
async function choose(i) {
  await until(modes + "[" + i + "]?.disabled===false");
  await e(modes + "[" + i + "].click()");
  await until(modes + "[" + i + "]?.ariaPressed==='true'");
}
try {
  await install(
    mock +
      `
  {
    const bridge=window.__TAURI_INTERNALS__,run=bridge.invoke;
    window.activityChanges=[];
    let preferences={enabled:false,tracks:false};
    bridge.invoke=async(cmd,a)=>{
      const r=a?.req;
      if(r?.cmd!=="discord_activity")return run(cmd,a);
      if(r.preferences){preferences=r.preferences;activityChanges.push(preferences);}
      return {available:true,preferences,status:"idle"};
    };
  }`,
  );
  await navigate("library=5");
  await until('!!document.querySelector(".deck")');
  await settings();
  assert.deepEqual(await e("activityChanges"), []);
  assert.equal(await e(modes + "[0].ariaPressed"), "true");
  await choose(2);
  await shot("public-room");
  await choose(1);
  await choose(0);
  assert.deepEqual(await e("activityChanges"), [
    { enabled: true, tracks: true },
    { enabled: true, tracks: false },
    { enabled: false, tracks: false },
  ]);
  assert.equal(await e(row + '.querySelector("[role=status]")===null'), true);
  console.log(
    "Discord activity starts off. Room, optional track and clear actions passed.",
  );
} finally {
  await dispose();
}
