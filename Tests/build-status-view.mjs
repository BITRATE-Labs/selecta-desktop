import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { buttonInsets, openDesk } from "./view-fixture.mjs";
const { install, navigate, e, shot, until, size, dispose } =
  await openDesk("build-status");
const fixture =
  mock +
  `
 const send=__TAURI_INTERNALS__.invoke;
 __TAURI_INTERNALS__.invoke=async(cmd,params)=>{
   const r=await send(cmd,params);
   if(cmd!=="request")return r;
   const op=params.req.cmd;
   if(op==="features"&&!ask.has("browser"))return {...r,kind:ask.has("testing")?"testing":"release",installation:ask.has("installed")?"installed":"portable",development:ask.has("trial"),candidate:ask.has("candidate")};
   if(op==="library")return {...r,root:"Example profile/Data"};
   if(op==="updates")return {policy:"off",configured:false,current:{app:"1.0.0"}};
   return r;
 };
 window.bar=()=>document.querySelector("[data-id=development-build]");
 window.statusButton=()=>document.querySelector("[data-id=install-status]");
 window.fits=()=>{
   const f=document.querySelector('footer'),h=document.querySelector('header');
   const box=f.getBoundingClientRect(),b=bar()?.getBoundingClientRect(),btn=statusButton()?.getBoundingClientRect();
   const wave=document.querySelector('[data-point="desk"]').getBoundingClientRect();
   const controls=[...f.children].map(el=>el.getBoundingClientRect()).filter(r=>r.width>0);
   return {
     padded:!btn||getComputedStyle(statusButton()).paddingLeft===getComputedStyle(statusButton()).paddingRight,
     inWindow:box.bottom<=innerHeight+.5 && !controls.some(r=>r.right>innerWidth+.5),
     last:!btn || (btn.width>20&&innerWidth-btn.right<14&&statusButton().ariaLabel.length>5),
     stacked:!b || (Math.abs(b.top-h.getBoundingClientRect().bottom)<1&&b.width===innerWidth&&b.height>14&&wave.top>=b.bottom),
     overlap:controls.some((r,i)=>i>0&&controls[i-1].bottom>r.top+1&&controls[i-1].right>r.left+1)
   };
 };
`;
async function open(mode) {
  await navigate("library=90&playing&" + mode);
  await until(
    "!!document.querySelector('footer')&&!!document.querySelector('.song')",
  );
}
async function check() {
  // The footer refits its labels on the next frame after a resize.
  await until("fits().inWindow && !fits().overlap");
  assert.deepEqual(await e("fits()"), {
    padded: true,
    inWindow: true,
    last: true,
    stacked: true,
    overlap: false,
  });
}
async function checkRoomControls() {
  await until(
    "document.querySelector('footer .roomStatus')?.textContent==='In sync'",
  );
  await check();
  for (const selector of [
    ".roomStatus",
    "[data-id=live-load]",
    ".loadMeter",
    "[data-id=speaker-mute]",
    "[data-id=size-reset]",
    ".installStatus",
  ]) {
    const insets = await e(buttonInsets("footer " + selector));
    assert.ok(
      Math.min(...insets) >= 6 && Math.abs(insets[0] - insets[1]) <= 1,
      selector + " insets " + insets,
    );
  }
  assert.ok(
    await e("document.querySelector('footer .roomStatus').offsetHeight >= 22"),
  );
  assert.ok(
    await e(`(() => {
      const zoom = document.querySelector('[data-id=size-reset]').getBoundingClientRect();
      const status = statusButton().getBoundingClientRect();
      return zoom.top < status.bottom && status.top < zoom.bottom;
    })()`),
    "keep zoom and installation on the same row",
  );
}
try {
  await install(fixture);
  await open("candidate");
  await until("!!bar()&&!!statusButton()");
  assert.match(await e("bar().innerText"), /Candidate.*Separate profile/s);
  assert.match(
    await e("document.querySelector('.titleVersion').textContent"),
    /Candidate/,
  );
  assert.match(await e("statusButton().ariaLabel"), /^QA profile/);
  for (const [w, h] of [
    [1920, 1080],
    [1100, 720],
    [760, 500],
  ]) {
    await size(w, h);
    await check();
    await shot("candidate-" + w);
  }
  await open("trial");
  await until("!!bar()&&!!statusButton()");
  assert.match(await e("bar().innerText"), /Development build/);
  assert.match(await e("statusButton().ariaLabel"), /^Portable/);
  for (const [w, h] of [
    [1440, 900],
    [1100, 720],
    [900, 740],
    [1920, 1080],
  ]) {
    await size(w, h);
    await shot("portable-" + w);
    await check();
  }
  await e("statusButton().click()");
  await until("!!document.querySelector('.dataLocation')");
  await e("document.querySelector('.dataLocation summary').click()");
  assert.equal(
    await e("document.querySelector('.dataLocation code').textContent"),
    "Example profile/Data",
  );
  await size(1100, 720);
  await shot("data");
  await open("installed");
  await until("!!statusButton()");
  assert.match(await e("statusButton().ariaLabel"), /^Installed/);
  assert.equal(await e("!!document.querySelector('footer .state')"), false);
  assert.equal(await e("!!bar()"), false);
  await check();
  await shot("installed");
  await e("joinRoom();snap.token++");
  await checkRoomControls();
  await e("document.querySelector('footer .roomStatus').click()");
  await until("!!document.querySelector('.roomEmblem')");

  await open("installed&testing&text=150");
  await until("!!bar()");
  await shot("large");
  await check();
  await open("installed&text=225");
  await until('document.documentElement.dataset.textPercent==="225"');
  for (const [w, h] of [
    [1024, 640],
    [760, 400],
  ]) {
    await size(w, h);
    await check();
    for (const selector of [
      "[data-id=toggleLibrary]",
      "[data-id=mark-mix]",
      "[data-id=audio-settings]",
      ".shortcutGuide",
    ]) {
      const insets = await e(buttonInsets("footer " + selector));
      assert.ok(Math.min(...insets) >= 6, selector + " insets " + insets);
    }
    await shot("footer-large-" + w);
  }
  await e("joinRoom();snap.token++");
  await checkRoomControls();
  await shot("footer-room-large");
  await size(2560, 1440);
  await checkRoomControls();
  const activity = await e(buttonInsets("footer [data-id=background-work]"));
  assert.ok(Math.min(...activity) >= 0, "activity icon insets " + activity);
  await open("");
  await until("!!statusButton()");
  assert.equal(await e("!!bar()"), false);
  assert.match(await e("statusButton().ariaLabel"), /^Portable/);
  await open("browser");
  assert.equal(await e("!!bar() || !!statusButton()"), false);
  console.log(
    "Testing, optimized trial, installed and portable release, data path, browser and compact desk passed.",
  );
} finally {
  await dispose();
}
