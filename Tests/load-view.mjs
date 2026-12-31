// A load changes the deck once: the title, artist, key, tempo and cover come
// together from the library, then the sound and its waveform. Order and states
// only, no speed limits. Run `npm run build` first.
// Usage: node Tests/load-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, e, until, shot, key, edge, dispose } =
  await openDesk("load");
const watched = `
window.deck1=()=>{
  const k=document.querySelector(".deck.a"),text=q=>k.querySelector(q)?.innerText.trim()??"";
  const play=k.querySelector("[data-id=play0]"),error=k.querySelector(".trackStatus").innerText==="Error";
  return {title:text("h2"),artist:text(".trackArtist"),tempo:text(".tempo").replace(/\\s+/g," "),cover:!!k.querySelector(".deckCover"),
    ready:!play.disabled,dim:getComputedStyle(play).opacity!=="1",wave:!!k.querySelector(".overview")?.dataset.bins,error};
};
window.watch=()=>{const seen=window.looks=[deck1()];const step=()=>{if(looks!==seen)return;const now=deck1();if(JSON.stringify(now)!==JSON.stringify(seen.at(-1)))seen.push(now);requestAnimationFrame(step)};requestAnimationFrame(step)};
window.choose=(n)=>{const row=document.querySelectorAll(".current [data-track]")[n];row.click();return row.querySelector(".rowTitle").innerText};
`;
try {
  await install(live + watched);
  await navigate("library=20");
  await until(
    "!!document.querySelector('.deck.a .deckCover')&&document.querySelectorAll('.current .sleeve[src]').length>6",
  );
  const old = await e("deck1().title");
  // Long enough to look at, short enough that nothing dims.
  await e("desk.decode=400");
  const title = await e("choose(4)");
  await e("watch()");
  await key("1");
  await until(
    `deck1().title===${JSON.stringify(title)}&&deck1().ready&&deck1().wave`,
  );
  const looks = await e("looks");
  assert.equal(looks[0].title, old);
  const loading = looks.filter((l) => l.title === title && !l.ready);
  assert.ok(loading.length > 0, "it shows before it can play");
  for (const look of looks) {
    assert.ok([old, title].includes(look.title), "never blank");
    assert.equal(look.dim, false, "a short load does not dim the deck");
    if (look.title !== title) continue;
    assert.deepEqual(
      [look.artist, look.tempo, look.cover],
      ["Artist 1", "174", true],
    );
    assert.ok(look.ready || !look.wave, "no waveform of the last track");
  }

  // A long one does.
  await e("desk.decode=2500");
  await e("choose(5)");
  await key("1");
  await until("!deck1().ready&&deck1().dim");
  await until("deck1().ready&&!deck1().dim");

  // A track that cannot be read is not shown as one that can play.
  await e("desk.decode=200;desk.refuse='later'");
  await e("choose(6)");
  await key("1");
  await until("deck1().error");
  await shot("refused");
  assert.deepEqual(
    await e("(({ready,wave,cover,tempo})=>[ready,wave,cover,tempo])(deck1())"),
    [false, false, false, ""],
  );
  await until("deck1().dim");
  assert.ok(
    await e(
      "document.querySelector('.deck.a').innerText.includes('Unreadable file')",
    ),
  );

  // A playing deck still asks first.
  await e("desk.refuse='';snap.view.board.cross=0");
  const next = await e("choose(7)");
  await key("1");
  await until(`deck1().title===${JSON.stringify(next)}&&deck1().ready`);
  await e("desk.controller(0)");
  await until("!!document.querySelector('.deck.a .playPulse')");
  await e("desk.log.length=0;choose(8)");
  await key("1");
  await until("!!document.querySelector('[data-id=replace-live-0]')");
  assert.deepEqual(await e("[deck1().title,desk.log.length]"), [next, 0]);
  assert.deepEqual(edge.logs, []);
  console.log("One clean change, long loads, a failed load and a live deck.");
} finally {
  await dispose();
}
