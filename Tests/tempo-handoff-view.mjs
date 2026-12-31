import assert from "node:assert/strict";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { e, install, size, navigate, until, shot, dispose } =
  await openDesk("tempo-handoff");
try {
  await install(
    mock +
      `
    window.testDecks = snap.view.board.decks;
    const [source, next] = testDecks;
    source.marks.bpm = 140;
    next.marks.bpm = 174;
    Object.assign(next,{playing:true,sync:true,leader:0,range:6,pitch:0});
    window.tempoOf = n => document.querySelector('[data-point="deck'+n+'"] .tempo');
    window.railOf = n => document.querySelector('[data-point="deck'+n+'"] .tempoRail');
    window.handoff = n => {
      Object.assign(testDecks[1-n],{playing:false,sync:false,held_bpm:null});
      Object.assign(testDecks[n], {leader:n,sync:true,playing:true,held_bpm:testDecks[1-n].marks.bpm});
      snap.view.board.tempo_master=n;
      snap.token++;
    };
    snap.token++;
  `,
  );
  await navigate("playing&library=20");
  await until("tempoOf(1)?.querySelector('strong')?.textContent==='140'");
  assert.equal(await e("tempoOf(1).dataset.outside"), "low");
  assert.equal(await e("railOf(1).dataset.outside"), "low");
  const dimensions =
    "JSON.stringify([railOf(1).clientHeight,railOf(1).clientWidth,railOf(1).querySelector('.railBase').clientHeight])";
  const before = await e(dimensions);
  await e("handoff(1)");
  await until("railOf(1).querySelector('input').ariaLabel==='Tempo'");
  assert.equal(await e(dimensions), before);
  assert.equal(
    await e("railOf(1).querySelector('output').textContent"),
    "−19.54%",
  );
  assert.match(
    await e("railOf(1).querySelector('input').getAttribute('aria-valuetext')"),
    /140 BPM.*19.54%.*±6%/,
  );
  assert.equal(await e("railOf(1).querySelector('input').value"), "0");
  for (const [w, h] of [
    [1366, 768],
    [1920, 1080],
    [3840, 1440],
  ]) {
    await size(w, h);
    await until("!!tempoOf(1)?.querySelector('.originalBpm[data-shown]')");
    assert.ok(
      await e(`(()=>{
      const delta=tempoOf(1).querySelector(".originalBpm"),r=delta.getBoundingClientRect(),head=delta.closest(".deckHead").getBoundingClientRect();
      return r.width>15 && r.height>=9 && r.left>=head.left && r.right<=head.right && delta.clientWidth >= delta.scrollWidth-1;
    })()`),
    );
    await shot("tempo-" + w);
  }
  await e("testDecks[1].range=100;snap.token++");
  await until(
    "!railOf(1).dataset.outside && !!railOf(1).querySelector('.effectiveCap')",
  );
  assert.equal(
    await e("tempoOf(1).querySelector('strong').textContent"),
    "140",
  );
  await e("handoff(0)");
  await until("railOf(0).dataset.outside==='high'");
  assert.equal(
    await e("railOf(0).querySelector('output').textContent"),
    "+24.29%",
  );
  await e("testDecks[0].held_bpm=148.4;snap.token++");
  await until("!railOf(0).dataset.outside");
  await e(
    "Object.assign(testDecks[0],{held_bpm:null,sync:false});snap.token++",
  );
  await until("!railOf(0).querySelector('.effectiveCap')");
  await e(
    "Object.assign(testDecks[0],{held_bpm:174,no_tempo:true});snap.token++",
  );
  await until("tempoOf(0).querySelector('strong').textContent==='–'");
  assert.equal(await e("!!tempoOf(0).dataset.outside"), false);
} finally {
  await dispose();
}
