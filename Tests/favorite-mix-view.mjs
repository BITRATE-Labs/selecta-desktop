// Run after npm run build. No local stem engine, profile or audio device.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, call, e, shot, size, until, install, dispose } =
  await openDesk("favorite-mix");
const source =
  mock +
  `
{
  const bridge=window.__TAURI_INTERNALS__,invoke=bridge.invoke;
  bridge.invoke=async(cmd,a)=>cmd==="waveform"?new Uint8Array(45000*6).fill(62).buffer:invoke(cmd,a);
  const hz=48000,b=snap.view.board;
  for (const s of songs)
    s.phrases=[0,22,44,66,88,110].map(at=>({kind:at===66?"drop":"phrase",at:at*hz,origin:"manual"}));
  for(const d of b.decks)d.pos=72*hz;
  if(location.search.includes("alone"))b.decks[1].playing=false;
  const send=()=>{snap.token++;window.dispatchEvent(new Event("desk-changed"))};
  window.seek=seconds=>{for(const d of b.decks)d.pos=seconds*hz;send()};
  window.fade=()=>{b.decks[1].fader=0.6;send()};
  window.button=()=>document.querySelector("[data-id=mark-mix]");
  window.press=()=>button().click();
  window.star=()=>button().ariaLabel+(button().ariaPressed===null?"":" "+button().ariaPressed);
  window.around=()=>JSON.stringify([button().previousElementSibling,button(),button().nextElementSibling]
    .filter(Boolean).map(n=>{const r=n.getBoundingClientRect();return [r.left,r.right]}));
  window.saved=()=>JSON.parse(localStorage.getItem("selecta-mix-marks-v1")??"[]");
  window.starred=()=>saved().map(g=>g.every(p=>p.favorite===true));
  window.undo=()=>document.querySelector(".undoToast [data-id=undo]").click();
  window.point=(i,seconds)=>{
    const el=document.querySelector("[data-point=overview"+i+"]"),box=el.getBoundingClientRect();
    const width=el.querySelector(".waveSurface").getBoundingClientRect().width;
    return { x:box.left+el.clientLeft+width*seconds/300,y:box.top+box.height/2 };
  };
}
`;
const ready = async () => {
  for (const i of [0, 1])
    await until(
      `document.querySelector("[data-point=overview${i}]")?.dataset.bins`,
    );
  await delay(300);
};
const is = (text) => until(`star()===${JSON.stringify(text)}`);
const stars = async (...expected) =>
  assert.deepEqual(await e("starred()"), expected);
try {
  await install(source);
  await navigate("decks=2&playing");
  await ready();
  await is("Mark mix");
  const place = await e("around()");
  await shot("1-mark-mix");

  // The offer lasts while the same points would be marked, whatever the mixer.
  await e("press()");
  await is("Favorite mix false");
  assert.equal(await e("around()"), place);
  await shot("2-favorite-offered");
  await e("fade()");
  await delay(3600);
  assert.equal(await e("star()"), "Favorite mix false");
  await e("press()");
  await is("Favorite mix true");
  await stars(true);
  assert.equal(await e("around()"), place);
  assert.ok(await e("saved()[0].every(p=>Math.abs(Date.now()-p.when)<60000)"));
  await shot("3-favorite");
  // A further press takes the star, not the mark.
  await e("press()");
  await is("Favorite mix false");
  await stars(false);
  await e("press()");
  await is("Favorite mix true");
  await delay(2400);
  assert.equal(await e("star()"), "Favorite mix true");
  await is("Mark mix");
  assert.equal(await e("around()"), place);
  await stars(true);

  // The phrase moves on right after the press. The offer stays three seconds
  // and still means the mix that was marked.
  await e("press()");
  await is("Favorite mix false");
  const marked = await e("saved()[0]");
  assert.deepEqual(
    marked.map((p) => p.at / 48000),
    [66, 66],
  );
  await e("seek(89)");
  await delay(2300);
  assert.equal(await e("star()"), "Favorite mix false");
  await e("press()");
  await is("Favorite mix true");
  await stars(true, true);
  assert.deepEqual(
    await e("saved()[0].map(({favorite,...p})=>p)"),
    marked,
    "nothing else about the mark changes",
  );
  await is("Mark mix");
  // Without a press it goes back after the three seconds.
  await e("press()");
  await is("Favorite mix false");
  await e("seek(111)");
  await delay(2300);
  assert.equal(await e("star()"), "Favorite mix false");
  await is("Mark mix");
  await stars(false, true, true);
  await e("seek(90)");
  await delay(300);
  assert.equal(await e("star()"), "Mark mix");
  // Undo removes the mark, and the offer with it.
  await e("seek(23)");
  await e("press()");
  await is("Favorite mix false");
  await e("press()");
  await is("Favorite mix true");
  await e("undo()");
  await is("Mark mix");
  await stars(false, true, true);

  // Saved, and drawn as a star.
  await call("Page.reload");
  await ready();
  await stars(false, true, true);
  const at = await e("point(1,66)");
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await until(
    "document.querySelector('.mixMarkHeader b')?.textContent==='Favorite mix'",
  );
  await shot("4-waveform");
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });

  // The list has both tracks of every favorite, newest first.
  const list = '[data-pane="0"] [data-source="mixes"]';
  await until(`!!document.querySelector('${list}')`);
  await e(`document.querySelector('${list}').click()`);
  const rows = `[...document.querySelectorAll('[data-pane="0"] .mixNote')]`;
  await until(rows + ".length===4");
  const notes = await e(rows + ".map(n=>n.textContent)");
  assert.match(notes[0], /^01:06 \+ .+ 01:06 · .+/);
  await shot("5-list");
  await e(
    `document.querySelector('[data-pane="0"] .trackStar[aria-label^="Favorite mix"]').click()`,
  );
  await until(rows + ".length===2");
  await stars(false, false, true);
  await e("undo()");
  await until(rows + ".length===4");
  await stars(false, true, true);

  // Recommended for one of the two: the favorite is first, with its star.
  await navigate("decks=2&playing&library=12&alone");
  await until("!!document.querySelector('[data-id=mark-mix]')");
  await e(`(() => {
    const id=snap.view.board.decks[0].id, other=n=>songs.filter(s=>s.id!==id)[n].id;
    localStorage.setItem("selecta-mix-marks-v1",JSON.stringify([1,2,3].map(n=>
      [{id,at:0},{id:other(n),at:0}].map(p=>n===3?{...p,favorite:true}:p))));
  })()`);
  await call("Page.reload");
  await ready();
  await e(
    `document.querySelector('[data-pane="0"] [data-source="recommended"]').click()`,
  );
  const badges = `[...document.querySelectorAll('[data-pane="0"] .recommendBadge')].map(n=>n.dataset.badge)`;
  await until(badges + ".includes('favorite')");
  assert.deepEqual((await e(badges)).slice(0, 2), ["favorite", "marked"]);
  await shot("6-recommended");

  // Wide enough for the names.
  await size(1900, 1000);
  await delay(500);
  const wide = await e("around()");
  await e("press()");
  await is("Favorite mix false");
  assert.equal(await e("around()"), wide);
  await shot("7-wide-offered");
  await e("press()");
  await is("Favorite mix true");
  assert.equal(await e("around()"), wide);
  await shot("8-wide-favorite");
  console.log(
    "Button, three seconds, star, undo, reload, list and order passed",
  );
} finally {
  await dispose();
}
