// The desk renders the real waveform, markers and muted-speaker nudge in an
// isolated window. No audio device, room or music is needed.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { call, navigate, e, shot, until, install, dispose, size } =
  await openDesk("mix-hints");
const fixture =
  mock +
  `
{
  catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
  const b=snap.view.board;
  b.cross=0;
  snap.audio.local.speakers=0;
  for(let i=0;i<4;i++){
    b.decks[i].parts=7;
    songs[i].phrases=[.035,.23,.75,.96].map((at,k)=>({at:Math.round(at*300*48000),kind:k===2?"build":"drop",origin:"detected"}));
  }
  window.step=(playing,fader,speakers,holding=false)=>{
    Object.assign(b.decks[0],{playing,fader,holding});
    snap.audio.local.speakers=speakers;
    snap.token++;
    window.dispatchEvent(new Event("desk-changed"));
  };
  window.waveBox=i=>document.querySelector('[data-point="overview'+i+'"]').getBoundingClientRect().toJSON();
  window.speakerTip=()=>document.querySelector(".speakerHint");
  window.markerTip=()=>[...document.querySelectorAll(".deckHint")].find(el=>el.textContent.includes("detected"));
}`;
const move = (x, y) =>
  call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });
const inspect = async (side, fraction, offset = 0) => {
  const wave = await e("waveBox(" + side + ")");
  const x = Math.round(wave.left + wave.width * fraction) + offset,
    y = Math.round(wave.top + wave.height * 0.5);
  await move(x, y);
  await until("!!markerTip()");
  const tip = await e("markerTip().getBoundingClientRect().toJSON()");
  const target = Math.max(
    10 + tip.width / 2,
    Math.min(x, (await e("innerWidth")) - 10 - tip.width / 2),
  );
  assert.ok(
    Math.abs(tip.left + tip.width / 2 - target) < 0.6,
    JSON.stringify({ x, y, tip, target }),
  );
  assert.ok(tip.top >= y && tip.bottom < (await e("innerHeight")));
  return tip;
};
const update = async (...args) => {
  await e("step(" + args.join() + ")");
  await delay(185);
};
async function absent() {
  await delay(95);
  assert.equal(await e("!!speakerTip()"), false);
}
try {
  await install(fixture);
  await size(1536, 864);
  await navigate("library=12");
  await until(
    "!!document.querySelector('[data-point=\"overview0\"][data-bins]')",
  );
  await delay(220);
  await inspect(0, 0.75);
  await shot("hover");
  await inspect(0, 0.75, 4);
  await inspect(0, 0.23);
  await inspect(0, 0.035);
  await inspect(1, 0.96);
  await move(5, 10);
  await until("!markerTip()");
  await absent();
  await update(true, 0, 0);
  await absent();
  await update(true, 1, 0, true);
  await absent();
  await update(true, 1, 0);
  await until("!!speakerTip()");
  for (const width of [1920, 1366, 1024, 760]) {
    await size(width, Math.round(width * 0.565));
    await delay(150);
    const bounds = await e(`(()=>{
      const r=speakerTip().getBoundingClientRect(),s=document.querySelector(".speakerLevel").getBoundingClientRect();
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {left:r.left,right:r.right,bottom:r.bottom,above:s.top,clickable:speakerTip().contains(hit),text:speakerTip().innerText};
    })()`);
    assert.ok(
      bounds.left > 0 &&
        bounds.right <= width &&
        bounds.bottom < bounds.above &&
        bounds.clickable &&
        bounds.text.includes("muted"),
      JSON.stringify(bounds),
    );
    if (width <= 1366) {
      // Only the mute control loses its optional label, even when the footer
      // hides monitor names to make room for another control.
      assert.equal(
        await e(
          'document.querySelector("[data-id=speaker-mute] span").getClientRects().length',
        ),
        0,
      );
    }
    if (width === 1366 || width === 760) await shot("notice-" + width);
  }
  await e("speakerTip().click()");
  await absent();
  assert.equal(await e("snap.audio.local.speakers"), 0);
  await update(false, 1, 0);
  await update(true, 1, 0);
  await absent();
  await update(true, 1, 0.3);
  await update(true, 1, 0);
  await absent();
  await update(true, 0, 0);
  await update(true, 1, 0);
  await until("!!speakerTip()");
  await update(true, 1, 0.1);
  await absent();
  console.log(
    "Pointer center and edge clamp, toggle, cooldown and speaker recovery passed",
  );
} finally {
  await dispose();
}
