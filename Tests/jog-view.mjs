import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, shot, call, e, until, edge, dispose } =
  await openDesk("waveform-jog");
const source =
  mock +
  `
{
const original=window.__TAURI_INTERNALS__.invoke;
const deck=snap.view.board.decks[0], start=performance.now();
deck.owner="solo";
deck.playing=true;
window.issued=[];
window.sampled=[];
window.byId=name=>document.querySelector('[data-id="'+name+'"]');
window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
  if(cmd==="request"&&args.req.cmd==="control") {
    issued.push(args.req.change);
    return null;
  }
  if(cmd!=="transport_view")return original(cmd,args);
  const t=performance.now();
  return {at:Math.round(t*48),levels:snap.view.levels,decks:snap.view.board.decks.map((d,i)=>i?{...d,speed:0,remaining:0}:{...d,pos:deck.pos+(t-start)*48,speed:1,remaining:0})};
};
const RealWorker=window.Worker;
window.Worker=class extends RealWorker {
  postMessage(m,...rest) {
    if(m.op==="tick"&&m.frame?.decks?.[0]) sampled.push([m.frame.decks[0].pos,m.frame.decks[0].speed]);
    return super.postMessage(m,...rest);
  }
};
}`;
async function box(selector) {
  return e(
    `(()=>{const el=document.querySelector('${selector}');el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,width:r.width}})()`,
  );
}
async function drag(view, distance, shift, hold = false) {
  const { x, y } = await box(view);
  const mouse = (type, dx) =>
    call("Input.dispatchMouseEvent", {
      type,
      x: x + dx,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
      modifiers: shift ? 8 : 0,
    });
  await e("issued.length=0");
  await mouse("mousePressed", 0);
  await mouse("mouseMoved", distance);
  if (hold) {
    await until("issued.length>0");
    await e("sampled.length=0");
    await delay(210);
    assert.equal(
      await e("issued.length"),
      1,
      "an idle hand should never keep sending bends",
    );
    const draws = await e("sampled");
    assert.ok(
      draws.length >= 2 &&
        draws.at(-1)[0] > draws[0][0] + 1600 &&
        draws.every(([, v]) => v === 1),
      JSON.stringify(draws),
    );
  }
  await mouse("mouseReleased", distance);
  await delay(50);
  return e("issued");
}
const options = async () => {
  await e('byId("viewPrefs").click()');
  await until('!!byId("options-Waves")');
  await e('byId("options-Waves").click()');
  await until('!!document.querySelector(".waveTuning")');
};
try {
  await install(source);
  await navigate("playing&library=64");
  await until(
    '!!document.querySelector("[data-point=wave0][data-bins]")&&sampled.length>2',
  );
  for (const [view, sign] of [
    ["[data-point=wave0]", -1],
    ["[data-point=overview0]", 1],
  ]) {
    for (const distance of [18, -18]) {
      const commands = await drag(view, distance, true, true);
      assert.deepEqual(
        commands.map((c) => [c.op, c.side, c.value, c.rim_only]),
        [["wheel", 0, sign * distance * 24, true]],
      );
    }
  }
  const scrub = await drag("[data-point=wave0]", 24, false);
  assert.equal(scrub.at(-1).op, "end_scrub");
  await options();
  await e(
    `(()=>{const select=document.querySelector('select[aria-label="Waveform drag"]');select.value="fine";select.dispatchEvent(new Event("change",{bubbles:true}));document.querySelector(".waveTuning").open=true;document.querySelector('[data-hint^="Flick a scrolling"] input').click()})()`,
  );
  await until(
    '!!document.querySelector("input[aria-label=\\"Backspin length\\"]")',
  );
  const practice = "[data-id=jog-practice]";
  assert.deepEqual(await drag(practice, 75, false), []);
  await until('!!byId("use-jog-practice")');
  assert.equal(await e('byId("use-jog-practice").textContent'), "Use 167%");
  await e(
    'document.querySelector(".wavePractice").scrollIntoView({block:"nearest"})',
  );
  await shot("calibrate");
  await e('byId("use-jog-practice").click()');
  await until(
    'JSON.parse(localStorage["test.settings"]).values["gesture.rimGain"]===167',
  );
  await e('byId("doneView").click()');
  await until('!document.querySelector(".waveTuning")');
  const commands = await drag("[data-point=wave0]", 20, false, true);
  assert.equal(commands[0].op, "wheel");
  assert.equal(commands[0].value, -801.6);
  assert.equal(
    (await drag("[data-point=wave0]", 20, true)).at(-1).op,
    "end_scrub",
  );
  assert.deepEqual(edge.logs, []);
  console.log(
    "Both waveforms kept advancing during signed rim turns. Shift, silent calibration and saved sensitivity passed.",
  );
} finally {
  await dispose();
}
