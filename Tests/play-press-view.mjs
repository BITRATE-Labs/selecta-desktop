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
// The fourth track has a cue on its first pad.
const answer=__TAURI_INTERNALS__.invoke;
__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  const r=await answer(cmd,a);
  if(a?.req?.cmd==="library"&&r?.catalog)(r.catalog.local??={})[songs[3].id]={manual:false,hidden:[],cues:[{key:"one",name:"One",at:96000,end:null,slot:0,kind:"cue"}]};
  return r;
};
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
      assert.deepEqual(await e("desk.log.map(c=>c.op)"), ["play", "pause"]);
      await e("new Promise(done=>setTimeout(done,3300))");
      assert.equal(await e("look()"), "dark", "the start was taken back");
    }
    // A press on a track that is still loading waits for it in the same way.
    const stopAll = () =>
      e("document.querySelector('[data-id=stop-all]').click()");
    const load = async (decode) => {
      await e(
        `desk.decode=${decode};desk.loaded.delete(songs[3].id);__TAURI_INTERNALS__.invoke('desk',{req:{cmd:'control',change:{op:'select',side:0,id:songs[3].id}}})`,
      );
      await until(
        "!first().length&&!!document.querySelector('[data-midi=\"a.sync\"]:disabled')&&!button().disabled",
      );
    };
    const place = () =>
      e(
        "__TAURI_INTERNALS__.invoke('desk',{req:{cmd:'control',change:{op:'seek',side:0,id:first().id,rev:first().rev,value:48000}}})",
      );
    const pad = () =>
      e("document.querySelector('[data-id=pad-0-0]:enabled').click()");
    await e("snap.pads.banks[0]='hot';snap.token++");
    for (const [start, taken] of [
      [presses.mouse],
      [presses.mouse, presses.mouse],
      [presses.mouse, stopAll],
      [presses.mouse, place],
      [pad],
      [pad, presses.mouse],
      [pad, place],
    ]) {
      await rest();
      await load(1900);
      if (start === pad) {
        // Only a pad with a cue has something to wait for.
        await until("!!document.querySelector('[data-id=pad-0-0]:enabled')");
        assert.ok(
          await e("!!document.querySelector('[data-id=pad-0-1]:disabled')"),
        );
      }
      await start();
      await until("look()==='lit waiting'");
      if (start === pad && !taken && !room) await shot("loading-pad");
      if (!taken && !room) await shot("loading");
      await taken?.();
      if (taken) {
        // At once, not when the two seconds are over.
        await until("look()==='dark'");
        assert.ok(!(await e("first().length")), "still loading");
      }
      await until("first().length>0");
      await until(`look()==='${taken ? "dark" : "lit sounds"}'`);
      await e("new Promise(done=>setTimeout(done,400))");
      assert.equal(await e("look()"), taken ? "dark" : "lit sounds");
    }
    // The desk gives up after two seconds. The button says so, and the next
    // press is a new start.
    await rest();
    await load(3200);
    await presses.mouse();
    await until("look()==='lit waiting'");
    await e("new Promise(done=>setTimeout(done,2250))");
    assert.equal(await e("look()"), "dark", "no start is waiting any more");
    await presses.mouse();
    await until("look()==='lit waiting'");
    await until("look()==='lit sounds'");
    await rest();
    await e("desk.wait=2000");
    await presses.keyboard();
    await until("look()==='lit waiting'");
    await until("look()==='lit sounds'");
  }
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

  // On a deck of another DJ this DJ's start can be taken back too.
  await navigate("library=20&room");
  await until("!!window.button?.()&&!button().disabled");
  await rest();
  await e(
    'desk.wait=900;first().owner="dj-2";snap.room.group.settings.open_control=true;snap.token++',
  );
  await until("!button().disabled");
  for (const back of [
    presses.keyboard,
    () => e("document.querySelector('[data-id=stop-all]').click()"),
  ]) {
    await e("desk.log=[]");
    await presses.keyboard();
    await until("look()==='lit waiting'");
    await back();
    await until("look()==='dark'");
    await e("new Promise(done=>setTimeout(done,1300))");
    assert.equal(await e("look()"), "dark");
    // Stop all also stops this DJ's own decks.
    assert.deepEqual(await e("desk.log.map(c=>c.op).filter(op=>op!=='stop')"), [
      "play",
      "pause",
    ]);
  }
  assert.deepEqual(edge.logs, []);
  console.log(
    "Play shows at once from mouse, keyboard and controller, waits visibly, can be taken back and recovers from a refusal, alone and in a room.",
  );
} finally {
  await dispose();
}
