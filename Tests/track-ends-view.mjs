// Use the real virtualized list and keyboard search, with no room or audio.
import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, call, dispose, size, shot } =
  await openDesk("track-ends");
try {
  await install(
    mock +
      `
  window.findTrackPart=q=>document.querySelector('[data-pane="0"] '+q);
  window.listEl=()=>findTrackPart(".songs");
  window.countRows=()=>Math.round(listEl().querySelector('[role=list]').offsetHeight / listEl().querySelector('[data-track]').offsetHeight);
  window.atTop=()=>listEl()?.querySelector('.sourceEdge.top:disabled');
  window.atEnd=()=>listEl()?.querySelector('.sourceEdge.bottom:disabled');
  window.visibleJump=(where)=>{
    const list=listEl(),box=list.getBoundingClientRect(),button=list.querySelector('.sourceEdge.'+where);
    if (!button || button.disabled) return false;
    const b=button.getBoundingClientRect();
    return b.right>box.left+list.clientWidth-6 && b.right<=box.left+list.clientWidth && b.top>=list.querySelector('.songHead').getBoundingClientRect().bottom-1 && b.bottom<=box.top+list.clientHeight+1 &&
      document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('button')===button;
  };
  window.trackIds=async()=>{
    const el=listEl(), ids=new Set();
    const tick=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    for (let y=0;y<el.scrollHeight;y+=Math.max(32, el.clientHeight-50)){
      el.scrollTop=y;
      await tick();
      for (const row of el.querySelectorAll('[data-track]')) ids.add(row.dataset.track);
    }
    el.scrollTop=0;
    await tick();
    return [...ids].sort();
  };
  window.elsewhere=ids=>songs.slice(5).reverse().find(t=>!ids.includes(t.id));
  `,
  );
  await navigate("library=1200&playing");
  await size(1240, 850);
  await until("!!atTop() && visibleJump('bottom')");
  const original = await e("listEl().scrollHeight");
  await e(
    "listEl().scrollLeft=300;listEl().querySelector('.sourceEdge.bottom').click()",
  );
  await until("!!atEnd() && visibleJump('top')");
  assert.equal(await e("listEl().scrollHeight"), original);
  assert.equal(
    await e("listEl().scrollHeight-listEl().clientHeight-listEl().scrollTop"),
    0,
  );
  await shot("end");
  await e("listEl().querySelector('.sourceEdge.top').click()");
  await until("!!atTop() && visibleJump('bottom') && listEl().scrollTop===0");
  await e("findTrackPart('[data-source=recommended]').click()");
  await until("!!findTrackPart('.recommendFor') && countRows()===50");
  assert.equal(
    await e("!!findTrackPart(':is(.rowCount,.resetResults > span)')"),
    false,
  );
  const top = await e("trackIds()");
  assert.equal(top.length, 50);
  await e("findTrackPart('[data-id=sort-title]').click()");
  await until(
    "findTrackPart('[data-id=sort-title]').dataset.sort==='ascending'",
  );
  assert.deepEqual(await e("trackIds()"), top);
  await shot("recommended");
  const next = await e("elsewhere(" + JSON.stringify(top) + ")");
  await e(`findTrackPart('input[aria-label="Search"]').select()`);
  await call("Input.insertText", { text: next.title });
  await until(
    "findTrackPart('[data-track]')?.dataset.track===" +
      JSON.stringify(next.id) +
      " && !listEl().querySelector('.sourceEdge')",
  );
  await shot("outside");
  console.log(
    "Track list edges, recommendation limit, sort and full-pool search passed",
  );
} finally {
  await dispose();
}
