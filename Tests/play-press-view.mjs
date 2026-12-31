// A press on Play shows at once, never dims while the desk works on it, and
// gives way to what the desk says. Order and states only, no speed limits.
// Run `npm run build` first. Usage: node Tests/play-press-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, e, until, shot, key, call, edge, dispose } =
  await openDesk("play-press");
// Every look the button had since watch(), without repeats.
const watched = `
window.button=()=>document.querySelector('[data-id="play0"]');
window.first=()=>snap.view.board.decks[0];
let looks;
window.look=()=>{const b=button(),c=getComputedStyle(b);return [b.matches(".lit")?"lit":"dark",c.opacity==="1"&&!b.disabled?"":"dim",b.dataset.waiting?"waiting":"",first().playing?"sounds":""].filter(Boolean).join(" ")};
window.watch=()=>{const mine=looks=[look()];const step=()=>{if(looks!==mine)return;const now=look();if(now!==mine.at(-1))mine.push(now);requestAnimationFrame(step)};requestAnimationFrame(step);};
window.seen=()=>looks;
`;
const click = async () => {
  const at = await e(
    "(()=>{const r=button().getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
  );
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type,
      ...at,
      button: type === "mouseMoved" ? "none" : "left",
      clickCount: 1,
    });
};
const presses = {
  mouse: click,
  keyboard: () => key("a"),
  controller: () => e("desk.controller(0)"),
};
const rest = async () => {
  await e("desk.wait=0;desk.refuse='';desk.log=[];desk.cut(0)");
  await until("look()==='dark'");
};
try {
  await install(live + watched);
  for (const room of ["", "&room"]) {
    await navigate("library=20" + room);
    await until("!!window.button?.()&&!button().disabled");
    for (const [how, press] of Object.entries(presses)) {
      const label = how + room;
      await rest();
      await e("watch()");
      await press();
      await until("look()==='lit sounds'");
      const start = await e("seen()");
      assert.ok(!start.join().match(/dim/), label + ": " + start);
      // Lit once, for good. The sound may come within the same frame.
      assert.equal(start.lastIndexOf("dark"), 0, label + ": " + start);
      await e("watch()");
      await press();
      await until("look()==='dark'");
      const stop = await e("seen()");
      assert.ok(!stop.join().match(/dim/), label + ": " + stop);
      assert.equal(stop.filter((s) => s.startsWith("lit")).length, 1, label);
    }

    // Straight after a stop the deck starts again.
    await presses.keyboard();
    await until("look()==='lit sounds'");
    await presses.keyboard();
    await until("look().startsWith('dark')");
    await presses.keyboard();
    await until("desk.log.length>=3&&look()==='lit sounds'");
    await e("new Promise(done=>setTimeout(done,400))");
    assert.equal(await e("look()"), "lit sounds");

    // The desk can refuse before or after it took the press.
    for (const refuse of ["now", "later"]) {
      await rest();
      await e(
        `desk.refuse="${refuse}";window.notices=[];addEventListener("notice",e=>notices.push(e.detail),{once:true})`,
      );
      await e("watch()");
      await presses.keyboard();
      await until("notices.length>0&&look()==='dark'");
      assert.deepEqual(await e("[button().ariaLabel,first().playing]"), [
        "Play 1",
        false,
      ]);
      await e("desk.refuse=''");
      await presses.keyboard();
      await until("look()==='lit sounds'");
    }

    // A deck that waits for its beat says so, and a second press takes the
    // start back.
    for (const press of [presses.mouse, presses.keyboard]) {
      await rest();
      await e("desk.wait=3000;watch()");
      await press();
      await until("look()==='lit waiting'");
      await until(
        "getComputedStyle(button().querySelector(':scope > svg')).opacity==='1'",
      );
      if (press === presses.mouse && !room) await shot("waiting");
      assert.ok(!(await e("seen().join()")).includes("dim"));
      await press();
      await until("look()==='dark'");
      assert.deepEqual(await e("desk.log.map(c=>c.op)"), ["play", "stop"]);
      await e("new Promise(done=>setTimeout(done,3300))");
      assert.equal(await e("look()"), "dark", "the start was taken back");
    }
    await rest();
    await e("desk.wait=2000");
    await presses.keyboard();
    await until("look()==='lit waiting'");
    await until("look()==='lit sounds'");
  }
  // The corner is the state. It eases from wherever it is, never past either
  // end, and quick presses still leave it where the deck is.
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await navigate("library=20&corner");
  await until("!!window.button?.()&&!button().disabled");
  await rest();
  await e(`
    window.corner=()=>parseFloat(getComputedStyle(button()).borderRadius);
    window.easing=()=>button().getAnimations().find(a=>a.transitionProperty==="--corner");
    window.square=corner();
    // Stop the next change of the corner this far in.
    window.hold=(ms)=>{window.held=false;button().addEventListener("transitionrun",()=>{const a=easing();a.pause();a.currentTime=ms;held=true},{once:true})};
    window.traced=[];
    const trace=()=>{traced.push(corner());requestAnimationFrame(trace)};trace();0`);
  await presses.keyboard();
  await until("look()==='lit sounds'&&!easing()");
  const [square, round] = await e("[square,corner()]");
  assert.ok(round > square * 1.5, square + " to " + round);
  for (const times of [2, 3, 2, 5]) {
    for (let n = 0; n < times; n++) await presses.keyboard();
    await e("new Promise(done=>setTimeout(done,500))");
    await until("['dark','lit sounds'].includes(look())&&!easing()");
    const [look, corner] = await e("[look(),corner()]");
    assert.equal(corner, look === "dark" ? square : round);
  }
  const corners = await e("traced");
  assert.ok(
    Math.min(...corners) > square - 0.1 && Math.max(...corners) < round + 0.1,
    "past the end: " + corners,
  );
  await rest();
  await until("!easing()");
  await e("hold(40)");
  await presses.keyboard();
  await until("held");
  const midway = await e("corner()");
  assert.ok(midway > square + 1 && midway < round - 1, "eased: " + midway);
  await e("hold(0)");
  await presses.keyboard();
  await until("held&&look()==='dark'");
  assert.ok(Math.abs((await e("corner()")) - midway) < 0.1, "no jump");
  await e("easing().finish();0");
  assert.equal(await e("corner()"), square);

  // The picture comes to rest where the sound did. It never steps back, nor
  // on by more than one frame's worth, whoever stops the deck.
  for (const room of ["", "&room"]) {
    await navigate("library=20&rest" + room);
    await until("!!window.button?.()&&!button().disabled");
    const stops = {
      ...presses,
      all: () => e("document.querySelector('[data-id=stop-all]').click()"),
    };
    for (const [how, stop] of Object.entries(stops))
      for (let n = 0; n < 3; n++) {
        await rest();
        await presses.keyboard();
        await until("look()==='lit sounds'");
        await e(
          `desk.traceWaves();new Promise(done=>setTimeout(done,${300 + 7 * n}))`,
        );
        const pressed = await e("performance.now()");
        await stop();
        await until("look()==='dark'");
        await e("new Promise(done=>setTimeout(done,400))");
        const rows = await e("desk.drawnWaves()");
        const end = await e("first().pos/48");
        const label = [how, room, JSON.stringify(rows)].join(" ");
        for (let k = 1; k < rows.length; k++) {
          const [time, moved] = [0, 1].map((x) => rows[k][x] - rows[k - 1][x]);
          if (rows[k][0] < pressed) continue;
          assert.ok(moved > -2, "back by " + moved + " " + label);
          assert.ok(moved < time + 17, "on by " + moved + " " + label);
        }
        assert.ok(Math.abs(rows.at(-1)[1] - end) <= 20, end + " " + label);
      }
  }

  // While a start is due the needles and meters are read all the time, so
  // they move with the sound. At rest they are not.
  await navigate("library=20&reads");
  await until("!!window.button?.()&&!button().disabled");
  const reads = () =>
    e(
      "(async()=>{const from=desk.reads;await new Promise(done=>setTimeout(done,900));return desk.reads-from})()",
    );
  const resting = await reads();
  await e("desk.wait=3000");
  await presses.keyboard();
  await until("look()==='lit waiting'");
  const waiting = await reads();
  assert.ok(waiting > 2 * resting, waiting + " reads, at rest " + resting);

  // Another DJ's start is theirs to take back.
  await navigate("library=20&room");
  await until("!!window.button?.()&&!button().disabled");
  await rest();
  await e(
    'desk.wait=900;first().owner="dj-2";snap.room.group.settings.open_control=true;snap.token++',
  );
  await until("!button().disabled");
  await presses.keyboard();
  await until("look()==='lit waiting'");
  await presses.keyboard();
  await until("look()==='lit sounds'");
  assert.deepEqual(await e("desk.log.map(c=>c.op)"), ["play"]);
  assert.deepEqual(edge.logs, []);
  console.log(
    "Play shows at once from mouse, keyboard and controller, waits visibly, can be taken back and recovers from a refusal, alone and in a room.",
  );
} finally {
  await dispose();
}
