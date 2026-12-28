// Keep deck waveforms legible while preserving the transport, pads and library.
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import console from "node:console";

const { install, navigate, e, size, shot, until, dispose } =
  await openDesk("density");
const scene =
  mock +
  `
catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
snap.pads.banks.fill("jump");
snap.room.online=true;
window.qid=id=>document.querySelector('[data-id="'+id+'"]');
window.over=()=>document.querySelector('[data-point=overview0]');
window.measure=()=>{
 const h=el=>Math.round(el?.getBoundingClientRect()?.height??0);
 const all=[...document.querySelectorAll("section.deck")];
 const clipped=[];
 for(const deck of all){
   const r=deck.getBoundingClientRect();
   for(const b of deck.querySelectorAll(".instruments button")){
     const bcr=b.getBoundingClientRect();
     if(bcr.width>0 && bcr.height>0 && (bcr.left<r.left-1||bcr.right>r.right+1||bcr.top<r.top-1||bcr.bottom>r.bottom+1))
       clipped.push([b.dataset.id??b.className,Math.round(bcr.bottom-r.bottom)]);
   }
 }
 return {count:all.length,deck:h(over()?.closest('.deck')),wave:h(over()),stack:h(document.querySelector("[data-point=wave0]")),play:h(qid("play0")),pad:h(qid("pad-0-7")),library:h(document.querySelector('.crate')),clipped:clipped.slice(0,4)};
};
window.setHeight=value=>{
 const el=qid("deck-wave-height");
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,String(value));
 el.dispatchEvent(new Event("input",{bubbles:true}));
};
`;
const click = async (id) => {
  await until('!!qid("' + id + '")');
  await e('qid("' + id + '").click()');
};
async function measure(w, h) {
  await size(w, h);
  await delay(220);
  const data = await e("measure()");
  console.log(w, h, JSON.stringify(data));
  assert.deepEqual(data.clipped, []);
  assert.ok(
    data.pad >= 15 && data.play >= 28 && data.library > 100,
    "Usable controls at " + w + " x " + h,
  );
  return data;
}
try {
  await install(scene);
  await navigate("library=100&decks=4");
  await until("!!window.over && !!over() && !!qid('play0')");
  let previous = 0;
  for (const [w, h] of [
    [820, 600],
    [1024, 768],
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ]) {
    const data = await measure(w, h);
    if (w === 1366 || w === 1920 || w === 3840) await shot("density-" + w);
    assert.ok(data.wave >= 24);
    if (w >= 1920) assert.ok(data.wave > previous);
    previous = data.wave;
  }
  await click("viewPrefs");
  await click("options-Waves");
  await until("!!qid('deck-wave-height')");
  assert.deepEqual(
    await e("[qid('deck-wave-height').value,qid('deck-wave-height').disabled]"),
    ["27", false],
  );
  const base = await e("measure()");
  let smaller = 0;
  for (const pct of [10, 27, 42]) {
    await e("setHeight(" + pct + ")");
    await until("qid('deck-wave-height').value==" + pct);
    const adjusted = await measure(3840, 2160);
    assert.equal(adjusted.stack, base.stack);
    assert.equal(adjusted.deck, base.deck);
    assert.ok(adjusted.wave > smaller);
    smaller = adjusted.wave;
  }
  await e(
    "snap.view.board.decks.slice(2).forEach(d=>{d.id='0'.repeat(64);d.length=0}); snap.token++",
  );
  await click("options-Decks");
  for (const count of [2, 4, 6, 8]) {
    await click("deck-count-" + count);
    await until("measure().count===" + count);
    await measure(1920, 1080);
    await measure(3840, 2160);
  }
  await click("deck-count-4");
  await click("doneView");
  await navigate("library=100&decks=4");
  await until("!!window.over && !!over() && !!qid('play0')");
  const restored = await measure(3840, 2160);
  assert.equal(restored.wave, smaller);
  assert.equal(restored.stack, base.stack);
} finally {
  await dispose();
}
