import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, size, shot, e, until, dispose, call } =
  await openDesk("deck-constraints");

const scene =
  mock +
  `
catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
snap.pads.banks.fill("jump");
window.librarySwitch=()=>document.querySelector('[data-id="toggleLibrary"]');
window.metrics=()=>[...document.querySelectorAll(".deckColumn .deck")].map(deck=>{
  const box=selector=>{
    const el=deck.querySelector(selector);
    if(!el)return null;
    const {left:x,top:y,width:w,height:h,right:r,bottom:b}=el.getBoundingClientRect();
    return {x,y,w,h,r,b,em:parseFloat(getComputedStyle(el).fontSize)};
  };
  const left=deck.closest(".deckColumn").hasAttribute("data-inward");
  const overview=box(".overview"),pad=box(".bankKeys button"),tabs=box(".bankModes"),keys=box(".bankKeys");
  const play=box(".play"),snap=box(".smartSnapButton"),master=box(".tempoMaster");
  const rail=box(".tempoRail .rail"), body=box(".deckBody");
  const near=(a,b)=>left ? a.x-b.r : b.x-a.r;
  const top=overview.b;
  const groups=[tabs,master,snap].filter(Boolean);
  const limits=(button)=>[button.w/button.em,button.h/button.em];
  const r=n=>Math.round(n*100)/100;
  const pause=box(".pauseHint");
  return {
    left, width:body.w, height:body.h,
    gaps:[near(play,keys),near(keys,box(".masterRow")),near(play,tabs)].map(r),
    tops:groups.map(g=>r(g.y-top)),
    pad:limits(pad).map(r),tab:limits(box(".bankTab")).map(r),master:limits(master).map(r),
    fader:r(rail.h), faderTop:r(rail.y-body.y),
    play:[play.w,play.h].map(r),
    pause:pause && [pause.x-play.x,play.r-pause.r,pause.y-play.y,play.b-pause.b].map(r),
    padPixels:[pad.w,pad.h,pad.em].map(r),
    tabsWidth:r(tabs.w), keysWidth:r(keys.w),
    clipped:[...deck.querySelectorAll(".instruments button")].some(btn=>{
      const a=btn.getBoundingClientRect();
      return a.width && (a.left<body.x-1 || a.right>body.r+1 || a.bottom>body.b+1)
    })
  };
});
`;

async function checkJumpLabels(width, text) {
  await size(width, Math.round(width * 0.565));
  await navigate("playing&library=12&text=" + text);
  await until(
    "!!document.querySelector('.bank.jump .bankKeys span') && document.documentElement.dataset.textPercent==" +
      text,
  );
  await delay(150);
  const measurements =
    await e(`[...document.querySelectorAll(".deck .bank.jump .bankKeys")]
  .filter(bank=>bank.clientWidth).map(bank=>[...bank.querySelectorAll("button span")].map(label=>({
    text:label.textContent,
    clipped:label.scrollWidth>label.clientWidth||!label.clientWidth,
    size:parseFloat(getComputedStyle(label).fontSize)
  })))`);
  assert.ok(measurements.length >= 2, "Need both sides of the mixer");
  for (const bank of measurements) {
    assert.equal(bank.length, 8);
    for (const label of bank)
      assert.ok(
        !label.clipped && label.size >= 10,
        width + " at " + text + "% hides " + label.text,
      );
  }
  if (width === 760) await shot("narrow-jumps");
}

const failures = [];
function check(m, label) {
  const expect = (ok, what) => {
    if (!ok) failures.push(label + " " + what);
  };
  expect(!m.clipped, "clipped controls");
  expect(
    Math.min(...m.gaps) >= -1 && Math.max(...m.gaps) <= 24,
    "gap between controls",
  );
  expect(
    Math.min(...m.tops) >= -1 && Math.max(...m.tops) <= 12,
    "gap below overview",
  );
  expect(Math.max(...m.tops) - Math.min(...m.tops) <= 2, "top alignment");
  expect(m.pad[0] <= 6.8 && m.pad[1] <= 2.25, "pad proportions");
  expect(m.tab[0] <= 6.5 && m.tab[1] <= 2.6, "tab proportions");
  expect(m.master[0] <= 10 && m.master[1] <= 2.7, "master proportions");
  expect(m.fader <= 321 && m.faderTop < 65, "pitch travel");
  expect(m.tabsWidth <= m.keysWidth + 1, "tabs outside pads");
  if (m.pause)
    expect(Math.max(...m.pause) - Math.min(...m.pause) < 1, "pause inset");
}

try {
  await install(scene);
  for (const [width, height, decks, text] of [
    [3840, 2100, 4, 110],
    [2560, 1440, 2, 80],
    [1920, 1080, 4, 100],
    [3840, 2160, 2, 225],
    [1366, 768, 4, 160],
    [1280, 1600, 2, 225],
  ]) {
    await size(width, height);
    await navigate("playing&library=24&decks=" + decks + "&text=" + text);
    await until(
      "!!window.librarySwitch && !!librarySwitch() && !!document.querySelector('.bankKeys button') && document.documentElement.dataset.textPercent==" +
        text,
    );
    if (await e('librarySwitch().ariaPressed==="true"'))
      await e("librarySwitch().click()");
    await until('librarySwitch().ariaPressed==="false"');
    // Resizing the folded library can land after its button changes state.
    await until("metrics()[0].height > " + Math.floor((height * 0.8) / decks));
    await delay(200);
    const label = width + "-" + decks + "-" + text;
    const deck = await e("metrics()");
    assert.equal(deck.length, decks);
    console.log(label, JSON.stringify(deck[0]));
    deck.forEach((m, i) => check(m, label + " deck " + (i + 1)));
    const point = await e(
      "(()=>{const r=document.querySelector('[data-id=play0]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
    );
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await until(
      'getComputedStyle(document.querySelector("[data-id=play0] .pauseHint")).opacity==="1"',
    );
    await shot(label);
  }

  for (const [width, text] of [
    [700, 100],
    [720, 225],
    [760, 100],
    [814, 160],
    [900, 100],
  ])
    await checkJumpLabels(width, text);
  assert.deepEqual(failures, []);
} finally {
  await dispose();
}
