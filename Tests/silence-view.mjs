// The muted-deck notice in the real UI with a fake backend, in headless Edge.
// Run `npm run build` first. Usage: node Tests/silence-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, openWindow, waitForPaint } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("silence", process.argv[2]);
const session = await openWindow(suite);
try {
  const { server, edge, call, e, shot, size } = session;
  // The machine may be busy, so wait for what should appear.
  const until = waitForPaint(e, 100, 300);
  const shown = () => until(`!!document.querySelector(".deckSilence")`);
  const open = async (query = "") => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html${query}`,
    });
    await until(
      `document.querySelectorAll(".timingLine .distance").length > 1`,
    );
  };
  // Each deck's timing line as the DJ sees it.
  const lines = () =>
    e(`[...document.querySelectorAll(".timingLine")].map(line=>{
      const box=line.getBoundingClientRect();
      const seen=q=>{const n=line.querySelector(q);const r=n?.getBoundingClientRect();return !!r&&r.width>0&&r.right<=box.right+1&&r.left>=box.left-1};
      const n=line.querySelector(".deckSilence");
      const kids=[...line.children].filter(x=>x.getBoundingClientRect().width>0).map(x=>x.getBoundingClientRect());
      return {width:line.clientWidth,notice:n?n.innerText.replace(/\\s+/g," "):"",alone:!!n?.classList.contains("alone"),disabled:!!n?.disabled,opacity:n?getComputedStyle(n).opacity:"",
        clipped:!!n&&n.scrollWidth>n.clientWidth+1,spill:line.scrollWidth>line.clientWidth||kids.some((r,i)=>i&&r.left<kids[i-1].right-1),
        drop:seen(".distance"),beats:seen(".phase"),time:seen("time"),left:seen(".remaining"),marks:seen(".markPads")}})`);
  const check = async (name, test) => {
    const all = await lines();
    console.log(name, JSON.stringify(all.slice(0, 3)));
    await shot("silence-" + name);
    for (const [i, x] of all.entries())
      assert.ok(!x.clipped && !x.spill, name + ": deck " + (i + 1) + " spills");
    try {
      test(all);
    } catch (error) {
      error.message = name + ": " + error.message;
      throw error;
    }
  };
  const alone = (x) => {
    assert.equal(x.notice, "Muted by crossfader");
    assert.ok(x.alone);
  };
  // Another deck is playing, so this one is being lined up.
  const quiet = (x) => {
    assert.match(x.notice, /^Muted( by crossfader)?$/);
    assert.ok(!x.alone && x.drop && x.time && x.marks);
  };
  const play = (...decks) =>
    e(
      `for(const [i,d] of snap.view.board.decks.entries())d.playing=${JSON.stringify(decks)}.includes(i);snap.token++`,
    );
  const sizes = [
    [1920, 1080],
    [1440, 900],
    [1100, 700],
    [980, 600],
  ];
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  await size(1440, 900);
  await open();
  // Another deck is heard, so this one waits.
  await play(0, 1);
  await delay(1000);
  assert.equal((await lines())[0].notice, "", "shown too early");
  // Nothing plays any more. The next start says at once what mutes it.
  await play();
  await delay(1000);
  await play(0, 2);
  await delay(300);
  alone((await lines())[0]);
  // Pause and play leave it there.
  await play(2);
  await delay(300);
  alone((await lines())[0]);
  await play(0, 2);
  await delay(100);
  alone((await lines())[0]);
  for (const [w, h] of sizes) {
    await size(w, h);
    await delay(500);
    await check("alone-" + w, (all) => [all[0], all[1]].forEach(alone));
  }
  await play(0, 1, 2);
  for (const [w, h] of sizes) {
    await size(w, h);
    await delay(500);
    await check("quiet-" + w, (all) => {
      const muted = all.filter((x) => x.notice);
      assert.equal(muted.length, 2);
      muted.forEach(quiet);
      if (w >= 1440) assert.ok(muted.every((x) => x.beats && x.left));
    });
  }
  // A real click makes one ordinary crossfader move.
  await size(1440, 900);
  await delay(500);
  const at = await e(
    `(()=>{const r=document.querySelector('[data-id="silence-0"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
  );
  const mouse = (type, more) =>
    call("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], ...more });
  await mouse("mouseMoved");
  await delay(900);
  await shot("silence-hint");
  for (const type of ["mousePressed", "mouseReleased"])
    await mouse(type, { button: "left", clickCount: 1 });
  await delay(400);
  assert.deepEqual(
    await e("sent.map(x=>[x.change.op,x.change.side,x.change.value])"),
    [["cross", 0, 0]],
  );
  await check("cleared", (all) => assert.ok(all.every((x) => !x.notice)));

  await e(
    `snap.view.board.master=0;snap.view.board.decks[2].trim=0;snap.token++`,
  );
  await until(
    `[...document.querySelectorAll(".deckSilence")].some(n=>n.innerText.includes("trim"))`,
  );
  await check("master-trim", (all) =>
    assert.deepEqual(
      all
        .map((x) => x.notice)
        .filter(Boolean)
        .sort(),
      ["Muted by master", "Muted by master", "Muted by trim"],
    ),
  );

  await open();
  await e("joinRoom()");
  for (const [state, decks] of [
    ["alone", [0]],
    ["quiet", [0, 1]],
  ]) {
    await play(...decks);
    await shown();
    for (const [w, h] of sizes) {
      await size(w, h);
      await delay(500);
      await check(`room-${state}-${w}`, (all) => {
        const muted = all.filter((x) => x.notice);
        assert.equal(muted.length, 1);
        if (state === "alone") alone(muted[0]);
        else assert.ok(!muted[0].alone);
      });
    }
  }

  for (const [name, query] of [
    ["2deck", "?decks=2"],
    ["8deck", "?decks=8"],
    // The eight-deck choice persists on reload.
    ["text150", "?text=150&decks=4"],
    ["text200", "?text=200&decks=4"],
  ]) {
    await size(1440, 900);
    await open(query);
    await play(0);
    await shown();
    await check(name + "-alone", (all) => {
      assert.equal(all.length, name === "2deck" ? 2 : name === "8deck" ? 8 : 4);
      alone(all.find((x) => x.notice));
    });
    await play(0, 1);
    await delay(400);
    await check(name + "-quiet", (all) => quiet(all.find((x) => x.notice)));
  }

  // The crossfader is left to the controller. The warning keeps its strength.
  // Let the locked fixture supply the controller preset on first read.
  await e('localStorage.removeItem("test.settings")');
  await open("?locked");
  await play(0);
  await shown();
  await check("locked", (all) => {
    alone(all[0]);
    assert.ok(all[0].disabled);
    assert.equal(all[0].opacity, "1");
  });
  assert.deepEqual(edge.logs, []);
  console.log("Muted-deck notice checks passed. Pictures: " + suite.shots);
} finally {
  session.close();
}
