// The way back to a track's own tempo on a deck: Tempo reset on the original
// beside the BPM, above the fader and in the deck menu, and a double click on
// the fader.
import assert from "node:assert/strict";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { e, call, install, size, navigate, until, shot, dispose } =
  await openDesk("tempo-reset");
try {
  await install(
    mock +
      `
    window.deckOf = (i) => snap.view.board.decks[i];
    window.refresh = (i, state) => {
      Object.assign(deckOf(i), state);
      snap.token++;
      dispatchEvent(new Event("desk-changed"));
    };
    window.part = (name, side = "a") => document.querySelector(".deck." + side + " " + name);
    window.moves = () => sent.splice(0)
      .filter((r) => /pitch|tempo_lock/.test(r.change?.op))
      .map((r) => [r.change.op, r.change.value, r.change.side]);
    window.places = () => JSON.stringify([...document.querySelectorAll(
      ".deck.a .deckHead > *, .deck.a .tempo > :not(.originalBpm), .deck.a .tempoRail > *",
    )].map((x) => { const r = x.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
  `,
  );
  const shown = (side = "a") =>
    e(`getComputedStyle(part(".originalBpm","${side}")).visibility`);
  const center = (name) =>
    e(
      `(()=>{const r=${name}.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,r.height]})()`,
    );
  const mouse = (type, x, y, clickCount = 1, button = "left") =>
    call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button,
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount,
    });
  const click = async (x, y, count = 1, button) => {
    await mouse("mousePressed", x, y, count, button);
    await mouse("mouseReleased", x, y, count, button);
  };
  const settled = () => e("new Promise((r)=>setTimeout(()=>r(moves()),120))");

  for (const [w, h] of [
    [1100, 700],
    [1366, 768],
    [1920, 1080],
  ]) {
    await size(w, h);
    await navigate("playing&library=20");
    await until("!!part('.originalBpm')");
    // Three figures before and after, so only the original can move a thing.
    await e("refresh(0,{sync:false,pitch:0})");
    assert.equal(await shown(), "hidden");
    // The first paint is over once two looks agree.
    await until(
      "new Promise((r)=>{const x=places();setTimeout(()=>r(places()===x),250)})",
    );
    const before = await e("places()");
    await shot("tempo-own-" + w);
    await e("refresh(0,{held_bpm:188})");
    await until("part('.tempo strong').textContent==='188'");
    assert.equal(await shown(), "visible");
    assert.equal(await e("part('.originalBpm').textContent"), "174");
    assert.equal(await e("places()"), before);
    assert.ok(
      await e(
        "[...document.querySelectorAll('.tempoReset')].every(x=>x.scrollWidth<=x.clientWidth)",
      ),
    );
    await shot("tempo-away-" + w);
    const [x, y] = await center("part('.originalBpm')");
    await click(x, y);
    assert.deepEqual(await settled(), [["tempo_lock", 1, 0]]);
    // On: lit at both places, on the same spot, and one press turns it off.
    await e("refresh(0,{held_bpm:174,tempo_lock:true})");
    await until("part('.tempoReset').ariaPressed==='true'");
    assert.equal(await shown(), "visible");
    assert.equal(await e("part('.originalBpm').ariaPressed"), "true");
    assert.equal(await e("places()"), before);
    await shot("tempo-on-" + w);
    await click(x, y);
    assert.deepEqual(await settled(), [["tempo_lock", 0, 0]]);
    await e("refresh(0,{tempo_lock:false})");
  }

  // A press beside the cap moves nothing, so a double click anywhere on the
  // rail sends one reset, and a third click does not take it back.
  const [x, y, height] = await center("part('.tempoRail input')");
  for (const state of [
    "{held_bpm:undefined,pitch:0}",
    "{held_bpm:undefined,pitch:3}",
    "{held_bpm:188,pitch:0}",
    "{held_bpm:undefined,pitch:0,sync:true,leader:1}",
  ])
    for (const at of [-0.45, -0.2, 0, 0.3]) {
      await e(`refresh(0,${state})`);
      const down = y + at * height;
      await click(x, down);
      await mouse("mousePressed", x, down, 2);
      // A hand is never quite still.
      await mouse("mouseMoved", x, down + 2, 2);
      await mouse("mouseReleased", x, down + 2, 2);
      assert.deepEqual(await settled(), [["reset_pitch", 0, 0]], state + at);
      await click(x, down + 2, 3);
      assert.deepEqual(await settled(), []);
    }
  // A drag still moves the fader, from where it was.
  await e("refresh(0,{held_bpm:undefined,pitch:0,sync:false})");
  await mouse("mousePressed", x, y + 20);
  for (let n = 1; n <= 12; n++) await mouse("mouseMoved", x, y + 20 + n);
  await mouse("mouseReleased", x, y + 32);
  const drag = await settled();
  assert.ok(drag.length && drag.every(([op]) => op === "pitch"));
  const [first, last] = [drag[0][1], drag.at(-1)[1]];
  assert.ok(first > 0 && first < 0.4 && last > 0.8 && last < 2, [first, last]);

  // The menu turns it on and off too.
  const menu = async () => {
    const [mx, my] = await center("part('.trackInfo h2')");
    await click(mx, my, 1, "right");
    const row = `document.querySelector('[data-id="menu-tempo-reset"]')`;
    await until("!!" + row);
    await shot("tempo-menu");
    const [bx, by] = await center(row);
    await click(bx, by);
    return settled();
  };
  await e("refresh(0,{held_bpm:188,pitch:0})");
  assert.deepEqual(await menu(), [["tempo_lock", 1, 0]]);
  await e("refresh(0,{held_bpm:174,tempo_lock:true})");
  assert.deepEqual(await menu(), [["tempo_lock", 0, 0]]);
  // A synced deck does not play at its own tempo.
  await e("refresh(0,{sync:true,leader:1})");
  await until("part('.tempoReset').ariaPressed==='false'");

  // Another DJ's deck shows the original and offers no press.
  await e("joinRoom();refresh(1,{held_bpm:188})");
  await until("part('.originalBpm','b').disabled");
  assert.equal(await shown("b"), "visible");
  await e("refresh(1,{held_bpm:174,tempo_lock:true})");
  await until("part('.originalBpm','b').ariaPressed==='true'");
  await shot("tempo-other-dj");
} finally {
  await dispose();
}
