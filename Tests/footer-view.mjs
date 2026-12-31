// Run after npm run build. The bottom bar at common widths, alone and in a room.
// node Tests/footer-view.mjs [png folder] [any second word: print, do not check]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const look = !!process.argv[3];
const { navigate, e, shot, size, until, install, dispose } =
  await openDesk("footer");
const source =
  mock +
  `
{
  const bridge=window.__TAURI_INTERNALS__,invoke=bridge.invoke;
  bridge.invoke=async(cmd,a)=>{
    const r=await invoke(cmd,a);
    return cmd==="request"&&a.req.cmd==="features"?{...r,installation:"portable"}:r;
  };
  window.change=()=>{snap.token++;window.dispatchEvent(new Event("desk-changed"))};
  window.foot=()=>document.querySelector("footer");
  window.items=()=>[...foot().children].filter(n=>n.offsetWidth);
  window.seen=(q)=>{const n=foot().querySelector(q);return !!n&&n.checkVisibility()&&n.getBoundingClientRect().width>0};
  window.bar=()=>{
    const rows=items().map(n=>n.getBoundingClientRect());
    return {
      height:foot().offsetHeight,
      wraps:new Set(rows.map(r=>Math.round((r.top+r.bottom)/2/3))).size>2,
      overlaps:rows.some((r,i)=>i&&rows[i-1].right>r.left+.5)||rows.at(-1).right>innerWidth+.5,
      cut:[...foot().querySelectorAll("button")].filter(b=>b.checkVisibility()&&!b.closest("[popover]")&&b.scrollWidth>b.clientWidth+1).map(b=>b.ariaLabel??b.textContent),
      mark:seen("[data-id=mark-mix] .steadyLabel"),
      without:foot().dataset.without,
      free:Math.round(foot().querySelector(".stemSlot").getBoundingClientRect().width),
    };
  };
  window.places=()=>JSON.stringify([...foot().querySelectorAll("button,input")].filter(b=>b.checkVisibility()&&!b.closest("[popover]")).map(b=>{
    const r=b.getBoundingClientRect();return [b.dataset.id??b.className,Math.round(r.left*10),Math.round(r.right*10)]}));
}
`;
const settled = async () => {
  // The labels refit on the next frame after a resize.
  await delay(400);
  return e("bar()");
};
try {
  await install(source);
  for (const mode of ["solo", "room"]) {
    await navigate("decks=4&playing&library=40");
    await until("!!document.querySelector('.song')&&!!foot()");
    if (mode === "room") {
      await e("joinRoom();change()");
      await until("seen('.roomStatus')");
    }
    for (const width of [2560, 1920, 1860, 1600, 1366, 1100]) {
      await size(width, 900);
      const got = await settled();
      const where = mode + " " + width;
      console.log(where, JSON.stringify(got));
      await shot(mode + "-" + width);
      if (look) continue;
      assert.equal(got.height, 27, where);
      assert.equal(got.wraps || got.overlaps, false, where);
      assert.deepEqual(got.cut, [], where);
      assert.equal(got.mark, true, where + " keeps the name of Mark mix");
      assert.equal(
        await e("foot().querySelector('[data-id=audio-settings]').textContent"),
        "",
      );
      // Playback, a mark and a new state leave every control in its place.
      const before = await e("places()");
      await e(
        "void (snap.view.board.decks.forEach(d=>d.pos+=48000*9),change())",
      );
      await e("foot().querySelector('[data-id=mark-mix]').click()");
      await until(
        "foot().querySelector('[data-id=mark-mix]').ariaLabel==='Favorite mix'",
      );
      if (mode === "room") {
        await e(
          "snap.room.group.transfers=snap.room.group.transfers.length?[]:[{source:snap.room.role,to:'dj-9'}];change()",
        );
        await delay(200);
      }
      await delay(200);
      assert.equal(await e("places()"), before, where + " stays still");
    }
  }
  if (!look) console.log("One row, one height and the order passed");
} finally {
  await dispose();
}
