// Realign decks that keep playing. The desk below moves on its own clock and
// lands a synced deck on its leader's beat, as the engine does.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-align");
const { install, e, until, shot, dispose, edge } = desk;
const { q, click, send, done, confirm, boot, open } = chatControls(desk);
const setup =
  scene +
  `
{
  const hz=48000, beat=60*hz/174, decks=snap.view.board.decks;
  catalog.private_tracks=[];
  window.at=(n)=>decks[n].pos/beat;
  window.pauses=0;
  window.refuse=false;
  window.drag=0;
  // Beats from the start of each file, all on one 174 BPM grid.
  window.lay=(...beats)=>beats.forEach((n,i)=>Object.assign(decks[i],{
    pos:n*beat, playing:true, sync:i>0, leader:0, length:hz*300, starts:1,
  }));
  window.double=(from,to)=>{
    decks[to].id=decks[from].id;decks[to].rev++;songs[to]=songs[from];
  };
  for(const t of songs){
    t.primary_drop=192*beat;
    t.marks={...t.marks,drop:192*beat};
    t.phrases=[0,64,128,192,256].map(n=>({at:n*beat,kind:n===192?"drop":"phrase",origin:"manual"}));
  }
  decks.forEach((d,i)=>{d.marks={...d.marks,drop:192*beat};if(i<3)d.fader=1;});
  snap.view.board.tempo_master=0;
  snap.room.online=true;
  lay(100,100,100);
  let last=performance.now();
  setInterval(()=>{
    const now=performance.now(),n=(now-last)*hz/1000;last=now;
    for(const d of decks)if(d.playing)d.pos+=n;
    snap.token++;
  },30);
  const api=window.__TAURI_INTERNALS__,original=api.invoke;
  api.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(cmd!=="request"||r.op!=="assistant_moves"||r.actions[0].op!=="align_point")return original(cmd,a);
    writes.push(r);
    if(refuse)return {ok:false,results:[{accepted:false}]};
    const [m]=r.actions,d=decks[m.side],ref=decks[m.align.leader];
    if(!r.approved||d.id!==m.id||d.rev!==m.rev||ref.id!==m.align.id||ref.rev!==m.align.rev)throw Error("Stale edit");
    if(d.playing!==m.expected_playing||ref.playing!==(m.expected_reference??true))throw Error("Playback changed");
    if(!d.playing&&!m.expected_mix)throw Error("Start needs levels");
    if(!m.overview_snap&&(m.align.at<ref.pos||m.value<d.pos&&d.playing))throw Error("Choose upcoming cues");
    let pos=m.value-(m.align.at-ref.pos)+drag;
    if(d.sync&&!drag){const off=(pos-ref.pos)/beat;pos=ref.pos+Math.round(off)*beat;}
    if(pos<0)throw Error("Choose a later point on this deck");
    d.pos=pos;d.playing=ref.playing;
    snap.token++;
    return {ok:true,results:[{accepted:true}]};
  };
}
`;
const auto = "[data-id=assistant-mode-auto]";
const move = (args) => `tool("realign",${JSON.stringify(args)})`;
const end = 'final("End of test")';
const result = () => e("asked.at(-1).context.results.at(-1).result");
const gap = async (deck, from = 1) =>
  Math.round((await e(`at(${from - 1})-at(${deck - 1})`)) * 100) / 100;
let member = 0;
async function prepare(state = "", query = "") {
  await boot("member=align-" + ++member + "&decks=4" + query);
  await e(`{const decks=snap.view.board.decks;${state};snap.token++;0}`);
  await open();
  await click(auto);
}
async function ask(question, ...steps) {
  const before = await e("writes.length");
  await send(question, [...steps, end].join());
  await done("End of test");
  await until(
    '!document.querySelector(".askStatus")&&!!document.querySelector(".askPanel form button:disabled")',
  );
  return (await e("writes.length")) - before;
}
const policy = (value) =>
  e(
    `{const s=JSON.parse(localStorage["test.settings"]);s.values["controller.policy"]=${JSON.stringify(value)};localStorage["test.settings"]=JSON.stringify(s);0}`,
  );
// The panel reads the next poll, not the write itself.
const lay = async (...beats) => {
  await e(`lay(${beats})`);
  await delay(150);
};
const running = async () =>
  assert.ok(await e("snap.view.board.decks.slice(0,3).every(d=>d.playing)"));

try {
  await install(setup);

  // The conversation that failed. Deck 3 is one beat off decks 1 and 2.
  await prepare("lay(100,100,99)");
  assert.equal(await ask("get it synced up", move({ action: "smart" })), 1);
  const first = await e("asked[0].context");
  const timing = first.desk.decks[2].timing;
  assert.equal(timing.reference, 1);
  assert.equal(timing.beatsLateWithinPhrase, 1);
  assert.equal(timing.beatsLateWithinBeat, 0);
  assert.equal(first.desk.decks[1].timing.beatsLateWithinPhrase, 0);
  assert.match(first.tools.realign, /Smart Sync.*Smart Snap/);
  assert.equal(await e("!!" + q(confirm)), false);
  assert.equal(await e("writes[0].actions[0].side"), 2);
  assert.equal(await gap(3), 0);
  await running();
  assert.match((await result()).completed, /Smart Sync deck 3.*on phrase/);
  await lay(100, 100, 99);
  assert.equal(
    await ask(
      "3 is off phrase, smart sync",
      move({ action: "smart", deck: 3 }),
    ),
    1,
  );
  assert.equal(await gap(3), 0);
  assert.equal((await result()).timing.beatsLateWithinPhrase, 0);
  await shot("realigned");
  // Deck 2 already agrees with deck 1, so naming it keeps the button's pair.
  await lay(100, 100, 99);
  const pair = { action: "smart", deck: 3, reference: 2 };
  assert.equal(await ask("smart sync 3 with 2", move(pair)), 1);
  const sent = await e("writes.at(-1).actions[0]");
  assert.equal(sent.overview_snap, undefined);
  assert.equal(sent.align.leader, 0);
  assert.equal(await gap(3), 0);
  // It does not when deck 2 is somewhere else.
  await lay(100, 90, 99);
  assert.equal(await ask("smart sync 3 with 2", move(pair)), 1);
  assert.equal(await gap(3, 2), 0);
  await lay(100, 100, 100);
  // Asking again must not nudge a deck that is already right.
  assert.equal(
    await ask("smart sync 3", move({ action: "smart", deck: 3 })),
    0,
  );
  assert.equal((await result()).unchanged, true);

  // One deck a beat off, another a whole phrase off.
  await prepare("lay(100,99,36)");
  assert.equal(
    await ask(
      "2 is a beat off and 3 is a phrase behind",
      move({ action: "beat", deck: 2 }),
      move({ action: "phrase", deck: 2 }),
      move({
        action: "shift",
        deck: 3,
        amount: 1,
        unit: "phrase",
        direction: "earlier",
      }),
    ),
    2,
  );
  const steps = await e("asked.at(-1).context.results.map(r=>r.result)");
  // Every beat already meets. Only the phrase was wrong.
  assert.equal(steps[0].unchanged, true);
  assert.equal(steps[1].timing.beatsLateWithinPhrase, 0);
  assert.equal(steps[2].timing.dropBeatsLate, 0);
  assert.deepEqual([await gap(2), await gap(3)], [0, 0]);
  await running();

  // Several decks off: say which, and move nothing.
  await prepare("lay(100,99,97);snap.view.board.tempo_master=0");
  assert.equal(await ask("line them up", move({ action: "phrase" })), 0);
  assert.match((await result()).error, /More than one deck.*: 2, 3/);

  // A double: exactly together, then offset on purpose.
  await prepare("lay(100,100,57);double(0,2)");
  // Deck 3 is the only one off phrase, so it need not be named.
  assert.equal(await ask("match the double", move({ action: "match" })), 1);
  assert.equal(await gap(3), 0);
  assert.match((await result()).completed, /exactly together/);
  const shift = { action: "shift", deck: 3, unit: "beat", direction: "later" };
  assert.equal(await ask("3 one beat later", move(shift)), 1);
  assert.equal(await gap(3), 1);
  assert.equal((await result()).timing.sameTrackBeatsLate, 1);
  assert.equal(
    await ask(
      "put bar 9 of deck 3 on bar 13 of deck 1",
      move({
        action: "points",
        deck: 3,
        reference: 1,
        referenceAt: (48 * 60) / 174,
        deckAt: (32 * 60) / 174,
      }),
    ),
    1,
  );
  assert.equal(await gap(3), 16);
  await running();

  // No usable pair falls back to the grid.
  await prepare(
    "songs.forEach(t=>{t.phrases=[];t.primary_drop=null});lay(300,300,283);" +
      "decks.forEach(d=>d.marks={...d.marks,drop:0})",
  );
  assert.equal(
    await ask("smart sync 3", move({ action: "smart", deck: 3 })),
    1,
  );
  assert.equal(await e("writes.at(-1).actions[0].overview_snap"), "playing");
  assert.equal(await gap(3), 0);

  // The desk said yes but the deck ended up elsewhere.
  await prepare("lay(100,100,99);drag=60*48000/174*8");
  assert.equal(
    await ask("smart sync 3", move({ action: "smart", deck: 3 })),
    1,
  );
  assert.match((await result()).error, /did not reach.*8 beats early/);
  assert.equal((await result()).completed, undefined);

  // Tempos that differ are reported as such.
  await prepare("lay(100,100,99);decks[2].sync=false;decks[2].pitch=-1");
  await ask("3 is off phrase", move({ action: "phrase", deck: 3 }));
  assert.equal((await result()).timing.tempoMatched, false);
  assert.match((await result()).next, /tempo sync/);

  // Refusals move nothing.
  for (const [name, state, query, reason] of [
    ["loop", "decks[2].loop_in=0;decks[2].loop_out=9e6", "", /Exit the loop/],
    ["reference loop", "decks[0].loop_out=9e6", "", /Exit the loop on deck 1/],
    ["owner", 'decks[2].owner="dj-2"', "", /deck you control/],
    ["platter", "decks[2].jog={touch:true}", "", /deck you control/],
    ["lock", 'snap.midi_targets=["c.seek"]', "", /locked to hardware/],
    ["grid", "decks[2].has_grid=false", "", /Set a beatgrid on deck 3/],
  ]) {
    if (name === "lock") await policy("hardware");
    await prepare("lay(100,100,99);" + state, query);
    const args = { action: "phrase", deck: 3 };
    if (name === "reference loop") args.reference = 1;
    assert.equal(await ask("fix deck 3", move(args)), 0, name);
    assert.match((await result()).error, reason, name);
    assert.equal(await gap(3), 1, name);
    if (name === "lock") await policy("assist");
  }
  // Another DJ's deck can still be the reference.
  await prepare('lay(100,100,99);decks[0].owner="dj-2"');
  const mate = { action: "phrase", deck: 3, reference: 1 };
  assert.equal(await ask("line 3 up with 1", move(mate)), 1);
  assert.equal(await gap(3), 0);

  // Ask every time still shows the move first. A swap during review stops it.
  await prepare("lay(100,100,99)");
  await click("[data-id=assistant-mode-ask]");
  await send("smart sync 3", [move({ action: "smart", deck: 3 }), end].join());
  await until("!!" + q(confirm));
  assert.match(await e(q(".askConfirm") + ".innerText"), /Jump while playing/);
  await e("snap.view.board.decks[2].rev++;snap.token++");
  await delay(170);
  await click(confirm);
  await done("End of test");
  assert.equal(await e("writes.length"), 0);

  // A paused deck starts in time, at the reviewed levels.
  await prepare("lay(100,100,20);decks[2].playing=false");
  assert.equal(
    await ask("smart sync 3", move({ action: "smart", deck: 3 })),
    1,
  );
  const start = await e("writes.at(-1).actions[0]");
  assert.deepEqual(start.expected_mix, [1, 1, 1, 1]);
  assert.equal(start.expected_playing, false);
  await running();
  console.log(
    "Smart Sync, beats, phrases, doubles, points, refusals, readback and review passed.",
  );
} catch (error) {
  console.log(
    await e(
      '[window.writes?.at(-1),window.asked?.at(-1)?.context?.results?.at(-1)?.result,document.querySelector(".askPanel")?.innerText.slice(-430)]',
    ).catch(String),
  );
  console.log(edge.logs.slice(-5));
  await shot("assistant-align-failure").catch(() => {});
  throw error;
} finally {
  await dispose();
}
