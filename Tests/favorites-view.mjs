// Run after npm run build. A synthetic crate and a clean profile in the real desktop UI.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, call, e, shot, until, install, dispose } =
  await openDesk("favorites");
const pane = '[data-pane="0"] ';
const one = (selector) =>
  "document.querySelector(" + JSON.stringify(selector) + ")";
const count = (selector) =>
  "document.querySelectorAll(" + JSON.stringify(selector) + ").length";
const list = (name) => pane + '[data-source="' + name + '"]';
const song = (i) =>
  pane + '.song[data-track="' + String(i + 1).repeat(64) + '"]';
const star = (i) => song(i) + " .trackStar";
const pressed = (i) => one(star(i)) + "?.ariaPressed";
const add = '[data-id="favorite-tracks"]';
const remove = '[data-id="unfavorite-tracks"]';

async function click(selector, event = "click", ctrlKey = false) {
  await until("!!" + one(selector));
  await e(
    one(selector) +
      ".dispatchEvent(new MouseEvent('" +
      event +
      "', {bubbles:true,ctrlKey:" +
      ctrlKey +
      ",clientX:230,clientY:480}))",
  );
}
async function visit() {
  await navigate("library=12&playing&decks=4");
  await until("!!" + one(list("mine-1")));
  await click(list("mine-1"));
  await until(count(song(0)) + "===2");
}
async function pointer(selector) {
  const point = await e(
    "(()=>{const b=" +
      one(selector) +
      ".getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()",
  );
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  for (const type of ["mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type,
      ...point,
      button: "left",
      clickCount: 1,
    });
}
async function geometry(width) {
  const sample = await e(`(() => {
    const cells=Array.from(document.querySelectorAll('${pane}.trackCell'));
    return cells.map(c=>{
      if(${width})c.style.width="${width}px";
      const bounds=c.getBoundingClientRect();
      const title=c.querySelector(".rowTitle").getBoundingClientRect();
      const star=c.querySelector(".trackStar").getBoundingClientRect();
      const marks=Array.from(c.querySelectorAll(":scope > span:not(.rowTitle),:scope > small")).map(s=>s.getBoundingClientRect());
      return {left:title.left, width:title.width, star:star.width, after:star.left>=title.right+4 && marks.every(b=>b.left>=star.right+4) && star.top>=bounds.top+1 && star.bottom<=bounds.bottom-1, fits:star.right<=bounds.right && marks.every(b=>b.right<=bounds.right+0.5)};
    })
  })()`);
  assert.ok(sample.length > 2);
  assert.ok(
    sample.every(
      (s) =>
        s.left === sample[0].left &&
        s.width > 24 &&
        s.star >= 17 &&
        s.after &&
        s.fits,
    ),
    JSON.stringify(sample),
  );
  return sample[0].left;
}

try {
  await install(
    mock +
      `
  {
    localStorage.setItem("selecta-reviewed-sets-v1",JSON.stringify([{
      name:"Practice fixture",mode:"Performance",tracks:[id(1)],pairs:[],accepted:[],
      frames:480000,start:0,end:480000,gap:2,edge:0,minimum:1
    }]));
    catalog.playlists[0].ids=[id(0),id(1),id(0),id(2),id(3)];
    songs[0].title="Long title for the opening track of the evening (Night Driver Remix)";
    catalog.selecta_vault=[id(0),songs[5].id];
    catalog.private_tracks=[id(1),songs[6].id];
    songs[2].tags=[{id:"a",color:"#77dbcd",name:"Late set"},{id:"b",color:"#ffaa55",name:"Peak"}];
    songs[3].unavailable="Unavailable";
    const bridge=window.__TAURI_INTERNALS__, run=bridge.invoke;
    window.deckLoads=[];
    bridge.invoke=async(cmd,a)=>{
      if(cmd==="waveform")return new ArrayBuffer(6000);
      if(["load","control","load_track"].includes(a?.req?.cmd))deckLoads.push(a.req.cmd);
      return run(cmd,a);
    };
  }`,
  );
  await visit();
  assert.equal(await e(count(list("favorites"))), 0);
  assert.ok((await e(count(pane + ".song .trackPrivacy"))) >= 2);
  assert.ok((await e(count(pane + ".song .tagChips"))) >= 1);
  const start = await geometry(0);
  await pointer(star(0));
  await until(count(song(0) + ' .trackStar[aria-pressed="true"]') + "===2");
  await until("!!" + one(list("favorites")));
  assert.equal(await geometry(0), start);
  assert.deepEqual(await e("deckLoads"), []);
  await shot("playlist");
  await geometry(188);
  await shot("narrow");
  await click(song(1), "contextmenu");
  await click(add);
  await until(pressed(1) + "==='true'");
  await visit();
  await until(pressed(0) + "==='true' && " + pressed(1) + "==='true'");
  await click(list("favorites"));
  await until(count(pane + ".song") + "===2 && " + pressed(1) + "==='true'");
  await shot("favorites");
  await click(song(1), "contextmenu");
  await click(remove);
  await until(count(pane + ".song") + "===1 && " + pressed(0) + "==='true'");
  await click(list("mine-1"));
  await click(song(0));
  await click(song(1), "click", true);
  await click(song(1), "contextmenu");
  await click(add);
  await until(pressed(0) + "==='true' && " + pressed(1) + "==='true'");
  await click(song(1), "contextmenu");
  await click(remove);
  await until(pressed(0) + "==='false' && " + pressed(1) + "==='false'");
  await until("!" + one(list("favorites")));
  await click(list("recommended"));
  await until(count(pane + ".song") + ">2");
  await geometry(0);
  assert.ok((await e(count(pane + ".song .recommendBadge"))) >= 1);
  await shot("recommended");
  console.log(
    "Favorites, aligned titles, mixed selection, persistence and deck isolation passed.",
  );
} finally {
  await dispose();
}
