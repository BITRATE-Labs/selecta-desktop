import assert from "node:assert/strict";
import process from "node:process";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("pickup-view", process.argv[2]);
const { server, edge, call, e, shot } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "pickup-timeout" });
try {
  await installDesk(
    call,
    mock +
      `
    const waiting = {pickup:"catch",waiting:true,value:0.3};
    const immediate = {pickup:"instant",waiting:false,value:0.7};
    snap.midi_positions = {"a.fader":waiting, "b.fader":immediate,"a.low":waiting,"b.low":immediate};
    snap.midi_targets = Object.keys(snap.midi_positions);
    snap.token++;
  `,
    1440,
    900,
  );
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=20`,
  });
  const count = (q) => `document.querySelectorAll('${q}').length`;
  await until(
    count(".ghostCap") + "===2 && " + count(".ghostPointer") + "===2",
  );
  const read = (control) =>
    e(`(()=>{
    const target=document.querySelector('[data-midi="${control}"]');
    const ghost=target.querySelector('.ghostCap,.ghostPointer');
    const style = getComputedStyle(ghost,'::after');
    return [target.dataset.pickup,style.backgroundColor, target.querySelector('[role=slider],input').getAttribute('aria-description'),getComputedStyle(ghost).borderTopStyle]
  })()`);
  const fader = await read("a.fader"),
    knob = await read("a.low");
  const instant = await read("b.fader"),
    other = await read("b.low");
  assert.equal(fader[0], "catch");
  assert.equal(instant[0], "instant");
  assert.equal(fader[1], knob[1]);
  assert.equal(instant[1], other[1]);
  assert.notEqual(fader[1], instant[1]);
  assert.equal(fader[3], "dashed");
  assert.equal(instant[3], "solid");
  assert.match(knob[2], /Catch/);
  assert.match(other[2], /Instant/);
  await shot("pickup-modes");
  // The native range track paints over an input background. Check pixels at
  // the hardware position, including over the filled part of the slider.
  await e('document.querySelector("[data-id=beat-open]").click()');
  await until('!!document.querySelector("#beatTools:popover-open")');
  const range = 'document.querySelector("#beatTools .depth input")';
  const depth = await e(range + ".value");
  for (const [state, mode, fraction, color] of [
    ["waiting", "Catch", 0.3, fader[1]],
    ["immediate", "Instant", 0.7, instant[1]],
  ]) {
    await e(
      `snap.midi_positions["mix.beatdepth"]=${state}; snap.midi_targets=Object.keys(snap.midi_positions); snap.token++`,
    );
    await until(
      `${range}.getAttribute("aria-description")?.includes("${mode}")`,
    );
    assert.equal(await e(range + ".value"), depth);
    const { x, y, width, height } = await e(
      range + ".getBoundingClientRect().toJSON()",
    );
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      clip: { x, y, width, height, scale: 1 },
    });
    const pixels = await e(`(async () => {
      const image = new Image();
      image.src = "data:image/png;base64,${data}";
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const x = Math.round(7.5 + (image.width - 15) * ${fraction});
      const rgb = ${JSON.stringify(color.match(/\d+/g).map(Number))};
      const {data: p} = ctx.getImageData(x - 4, 0, 9, image.height);
      let count = 0;
      for(let i = 0; i < p.length; i += 4)
        if(rgb.every((part, j) => Math.abs(p[i + j] - part) < 3)) count++;
      return count;
    })()`);
    assert.ok(pixels >= 16, mode + " visible at the physical depth");
  }
  await e(`snap.view.board.beat_fx = {
    effect: 0, target: 1, step: 3, depth: 0.42, on: true, elapsed: 0
  }; snap.beat_fx_bpm = 174; snap.token++`);
  await until(
    'document.querySelector(".fxLevel output")?.textContent === "42%"',
  );
  const readFx = (q, property) =>
    e(`document.querySelector('#beatTools ${q}').${property}`);
  assert.equal(await readFx("[data-id=beat-on]", "ariaPressed"), "true");
  assert.equal(
    await readFx("[data-id=beat-select]", "selectedOptions[0].label"),
    "Low Cut Echo",
  );
  assert.equal(
    await readFx(
      ".fxChoice label:last-child select",
      "selectedOptions[0].label",
    ),
    "Deck 2",
  );
  assert.equal(await readFx(".fxClock strong", "textContent"), "172 ms");
  assert.equal(await readFx(".fxClock small", "textContent"), "174 BPM");
  assert.equal(await readFx(".fxPickup", "textContent"), "Instant · Knob 70%");
  assert.equal(
    await readFx(".depth .rotor", 'getAttribute("aria-valuenow")'),
    "0.42",
  );
  assert.ok(
    await readFx(
      ".fxLevel output",
      "checkVisibility({ opacityProperty: true, visibilityProperty: true })",
    ),
  );
  await shot("beat-fx");
  const size = () => e('document.querySelector("#beatTools").offsetHeight');
  const height = await size();
  await e('snap.midi_positions["mix.beatdepth"].value=0.42; snap.token++');
  await until('!document.querySelector("#beatTools .fxPickup")');
  assert.equal(await size(), height);
  await e("snap.pads.beat_blocked=true; snap.token++");
  await until('!!document.querySelector("#beatTools .fxBlocked")');
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1060,
    height: 650,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await until(
    'document.querySelector("#beatTools").getBoundingClientRect().bottom <= innerHeight',
  );
  await shot("beat-fx-compact");
  await e('document.querySelector("#beatTools .modalDismiss").click()');
  await until('!document.querySelector("#beatTools:popover-open")');
  await e(
    'snap.midi_positions["b.fader"]={...waiting,pickup:"zero"};snap.token++',
  );
  await until(count(".rail[data-pickup=catch]") + "===2");
  assert.match((await read("b.fader"))[2], /zero/);
  await e("snap.midi_positions={};snap.token++");
  await until(count(".ghostCap,.ghostPointer,[data-pickup]") + "===0");
} finally {
  await suite.removeWithRetries(edge, server);
}
