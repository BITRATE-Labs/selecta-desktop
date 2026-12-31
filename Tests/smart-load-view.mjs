// Double-click real library rows against a desk that acknowledges a load and
// Sync separately. The engine tests check the actual fader and transport.
import assert from "node:assert/strict";
import { mock } from "./fake-desk.mjs";
import { installDesk, viewFixture, waitForDesk } from "./view-fixture.mjs";

const suite = viewFixture("smart-load");
const server = await suite.serve();
let edge;
try {
  edge = await suite.open();
  const { call, evaluate: read } = edge.page;
  await installDesk(
    call,
    `${mock}
    snap.room.online=true;
    window.notices=[];
    window.addEventListener("notice",e=>notices.push(e.detail));
    const b=snap.view.board;
    if(ask.has("lead")){
      b.tempo_master=0;
      Object.assign(b.decks[0],deck(0),{playing:true,owner:"solo"});
    }
    localStorage.removeItem("test.settings");
    if(ask.has("paused"))localStorage.setItem("selecta-control-choices-v1",JSON.stringify({live:false}));
    if(ask.has("unmatched"))songs[2].has_grid=false;
    const beat=48000*60/174;
    // 20.5 beats are left and the new drop is 16 beats in: no phrase fits.
    if(ask.has("ending"))b.cross=0;
    if(ask.has("ending"))Object.assign(b.decks[0],{marks:{...b.decks[0].marks,grid:b.decks[0].length-400*beat},pos:b.decks[0].length-20.5*beat});
    if(ask.has("ending"))songs[2].phrases=ask.has("nodrop")?[]:[{at:16*beat,kind:"drop",origin:"manual"}];
    if(ask.has("late"))b.decks[0].pos=b.decks[0].length-.5*beat;
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      const c=a?.req?.change;
      if(!c||!["select","sync"].includes(c.op))return invoke(cmd,a);
      sent.push(a.req);
      const d=b.decks[c.side];
      if(c.op==="select")Object.assign(d,{id:c.id,rev:d.rev+1,length:48000*300,starts:0,pos:0,
        has_grid:!ask.has("unmatched"),owner:"solo",fader:c.mute_on_load?0:d.fader});
      else if (ask.has("refused")) throw Error("Sync refused");
      else if (!ask.has("silent")) Object.assign(d,{sync:true,leader:0});
      snap.token++;
      return null;
    };`,
  );
  const until = waitForDesk(edge, {
    details: async () => JSON.stringify(await read("[sent,notices]")),
  });
  for (const query of [
    "empty",
    "all",
    "empty&lead&paused",
    "empty&lead&unmatched",
    "empty&lead&refused",
    "empty&lead&silent",
    "empty&lead&ending&late",
    "empty&lead&ending",
    "empty&lead&ending&nodrop",
    "empty&lead",
  ]) {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?${query}`,
    });
    await until('!!document.querySelector(".song[data-track]")');
    await read(`document.querySelector('.song[data-track="'+id(2)+'"]')
      .dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`);
    await until('sent.some(r=>r.change.op==="select")');
    const request = await read('sent.find(r=>r.change.op==="select")');
    assert.ok(!request.change.mute_on_load && !request.catch, query);
    if (query.endsWith("late"))
      await until('notices.includes("Deck 2 paused. Deck 1 ends in 1 s.")');
    if (query === "empty&lead" || /ending(&nodrop)?$/.test(query)) {
      await until('sent.some(r=>r.change.op==="align_point")');
      const start = await read('sent.find(r=>r.change.op==="align_point")');
      assert.ok(start.change.mute_on_load && start.catch);
      assert.equal(start.change.side, 1);
      if (query.includes("ending")) {
        // The next bar line is 4.5 beats on, or 380 beats after the grid.
        const [left, target] = await read(
          "[(b.decks[0].length - sent.at(-1).change.align.at) / beat, sent.at(-1).change.value / beat]",
        );
        assert.ok(Math.abs(left - 16) < 0.001, `${query}: ${left}`);
        assert.ok(Math.abs(target - 8) < 0.001, `${query}: ${target}`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(
          await read('sent.filter(r=>r.change.op==="align_point").length'),
          1,
        );
        assert.deepEqual(await read("notices"), []);
      }
    } else {
      if (query.includes("refused") || query.includes("silent")) {
        await until('sent.some(r=>r.change.op==="sync")');
        if (query.includes("refused"))
          await until('notices.some(n=>n.includes("Sync refused"))');
        else await new Promise((resolve) => setTimeout(resolve, 1650));
        await read(
          "void (Object.assign(b.decks[1], {sync:true, leader:0}), snap.token++)",
        );
        await new Promise((resolve) => setTimeout(resolve, 280));
      }
      if (query.includes("unmatched"))
        await until('notices.some(n=>n.includes("No beat grid"))');
      assert.equal(
        await read(
          'sent.some(r=>["align_point","fader"].includes(r.change.op))',
        ),
        false,
        query,
      );
    }
  }
  assert.deepEqual(edge.logs, []);
} finally {
  await suite.removeWithRetries(edge, server);
}
