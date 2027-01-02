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
    if(ask.has("memory")){
      localStorage.setItem("selecta-control-choices-v1",JSON.stringify({live:false,assisted:true,start:"memory"}));
      catalog={...catalog,local:{[songs[2].id]:{cues:[{at:96000,key:"m",name:"",kind:"cue",slot:null,memory:true}],hidden:[]}}};
    }
    if(ask.has("unmatched"))songs[2].has_grid=false;
    const beat=48000*60/174;
    // 20.5 beats are left and the new drop is 16 beats in: no phrase fits.
    if(ask.has("ending"))b.cross=0;
    if(ask.has("ending"))Object.assign(b.decks[0],{marks:{...b.decks[0].marks,grid:b.decks[0].length-400*beat},pos:b.decks[0].length-20.5*beat});
    if(ask.has("ending"))songs[2].phrases=ask.has("nodrop")?[]:[{at:16*beat,kind:"drop",origin:"manual"}];
    if(ask.has("early")){
      // The next line of the playing track is 11 beats on, the new drop 8 beats in.
      songs[2].primary_drop=8*beat;
      songs[2].phrases=[{at:8*beat,kind:"drop",origin:"manual"}];
      b.decks[0].pos=48000*66+53*beat;
      window.roll=()=>{b.decks[0].pos+=3.2*beat;snap.token++};
    }
    if(ask.has("sole")){
      Object.assign(b.decks[1],deck(1),{owner:"solo",playing:ask.has("others"),fader:1});
      b.cross=0;
      if(ask.has("closed"))b.decks[0].fader=0;
      if(ask.has("stopped"))b.decks[0].playing=false;
    }
    if(ask.has("late"))b.decks[0].pos=b.decks[0].length-.5*beat;
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      const c=a?.req?.change;
      if(!c||!["select","sync"].includes(c.op))return invoke(cmd,a);
      sent.push(a.req);
      const d=b.decks[c.side];
      if(c.op==="select")Object.assign(d,{id:c.id,rev:d.rev+1,length:48000*300,starts:0,pos:0,
        playing:false,has_grid:!ask.has("unmatched"),owner:"solo",fader:c.mute_on_load?0:d.fader});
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

  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?${query}`,
    });
    await until('!!document.querySelector(".song[data-track]")');
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const row = `document.querySelector('.song[data-track="'+id(2)+'"]')`;

  // A drop soon after the start waits for the next line, then starts once.
  await open("empty&lead&early");
  await read(
    `${row}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
  );
  await until('notices.includes("Deck 2 starts in 2 s.")');
  await wait(400);
  assert.equal(await read('sent.some(r=>r.change.op==="align_point")'), false);
  await read("void roll()");
  await until('sent.some(r=>r.change.op==="align_point")');
  assert.equal(
    await read("Math.round(sent.at(-1).change.value / beat)"),
    8,
    "the drop lands on the line",
  );
  await wait(400);
  assert.deepEqual(
    await read(
      '[sent.filter(r=>r.change.op==="align_point").length, notices.length]',
    ),
    [1, 1],
  );

  // Another deck that comes on air meanwhile ends the wait, and says so.
  await open("empty&lead&early");
  await read(
    `${row}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
  );
  await until('notices.includes("Deck 2 starts in 2 s.")');
  await read(
    "void (Object.assign(b.decks[2], {...b.decks[0], id:id(4), rev:9, assign:0}), snap.token++)",
  );
  await until('notices.includes("Deck 2 stays paused.")');
  await read("void roll()");
  await wait(400);
  assert.equal(await read('sent.some(r=>r.change.op==="align_point")'), false);

  // A called memory cue moves the deck and its Cue together.
  await open("empty&lead&early");
  await read(
    `${row}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
  );
  await until('notices.includes("Deck 2 starts in 2 s.")');
  await read(
    "void (Object.assign(b.decks[1], {pos:96000, marks:{...b.decks[1].marks, cue:96000}}), snap.token++)",
  );
  await until('notices.includes("Deck 2 stays paused.")');

  // Stopped at its first memory cue, a track also returns there with Cue.
  await open("empty&lead&memory");
  const saved = await read("b.decks[1].marks");
  await read(
    `${row}.dispatchEvent(new MouseEvent("dblclick",{bubbles:true,cancelable:true}))`,
  );
  await until('sent.some(r=>r.change.op==="seek")');
  const parked = await read('sent.find(r=>r.change.op==="seek").change');
  assert.equal(parked.value, 96000);
  assert.deepEqual(parked.marks, { ...saved, cue: 96000 });

  // Replacing the only deck people hear goes on with the new track.
  for (const [query, plays] of [
    ["lead&sole", 1],
    ["lead&sole&paused", 0],
    ["lead&sole&closed", 0],
    ["lead&sole&stopped", 0],
    ["lead&sole&others", 0],
  ]) {
    await open(query);
    await read(`${row}.click()`);
    await wait(200);
    const midi = (list) =>
      read(
        `void (snap.navigation=${JSON.stringify(list)}, snap.token++, window.dispatchEvent(new Event("desk-changed")))`,
      );
    await midi([{ op: "load", side: 0, value: 0 }]);
    if (!query.includes("closed") && !query.includes("stopped")) {
      await until('!!document.querySelector(".loadPrompt")');
      await midi([
        { op: "browse", side: 0, value: 1 },
        { op: "browsepress", side: 0, value: 0 },
      ]);
    }
    await until('sent.some(r=>r.change.op==="select")');
    if (plays) await until('sent.some(r=>r.change.op==="play")');
    await wait(600);
    const played = await read('sent.filter(r=>r.change.op==="play")');
    assert.equal(played.length, plays, query);
    if (plays) assert.equal(played[0].change.side, 0);
    if (plays) assert.equal(played[0].goes_on, true);
  }
  assert.deepEqual(edge.logs, []);
} finally {
  await suite.removeWithRetries(edge, server);
}
