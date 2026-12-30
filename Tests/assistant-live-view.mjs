import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { clock as cueTime } from "../src/mix-labels.ts";
import { openDesk } from "./view-fixture.mjs";
import { chatControls } from "./assistant-fixture.mjs";
import { liveScene } from "./assistant-live-fixture.mjs";

const desk = await openDesk("assistant-live");
const { e, install, until, shot, size, edge, dispose } = desk;
const { q, click, send, done, toggle, confirm, boot, open } =
  chatControls(desk);
const live = "[data-id=assistant-live]",
  stop = "[data-id=assistant-live-stop]";
const clock = "document.querySelector('.askNow')?.textContent";
const minutes = process.env.SELECTA_LIVE_HOUR === "1" ? 60 : 4;
const auto = "[data-id=assistant-mode-auto]";
const on = q(toggle) + ".dataset.live==='true'";
const wait = async (predicate, ms = 8000) => {
  const end = Date.now() + ms;
  do {
    if (await e(predicate)) return;
    await delay(75);
  } while (Date.now() < end);
  throw Error("Still waiting for " + predicate);
};
async function checkPlanSize() {
  const plan = "[data-id=assistant-plan]";
  const reset = await e(
    "document.documentElement.style.getPropertyValue('--text-scale')",
  );
  const reachable = (selectors) =>
    wait(
      "(" +
        JSON.stringify(selectors) +
        ").every(selector => {" +
        "const b=document.querySelector(selector); if(!b)return false;" +
        "const r=b.getBoundingClientRect();return r.width>0 && r.height>0 && b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})",
    );
  try {
    const sizes = [
      [420, 300],
      [760, 432],
      [990, 540],
      [1440, 900],
    ];
    for (const [width, height, scale] of sizes.flatMap(([w, h]) =>
      [1, 1.5, 2.25].map((scale) => [w, h, scale]),
    )) {
      await size(width, height);
      await e(
        "document.documentElement.style.setProperty('--text-scale','" +
          scale +
          "')",
      );
      const stamp = ".askTimeline > div:last-child span:nth-child(2)";
      await e(q(stamp) + ".scrollIntoView({block:'center'})");
      await reachable([stop, plan, stamp]);
      if (width === 420 && scale === 2.25) await shot("live-plan-small");
      assert.ok(
        await e(
          "Array.from(document.querySelectorAll('.askTimeline > div')).every(row => row.scrollWidth <= row.clientWidth + 1)",
        ),
      );
      await click(plan);
      await reachable([
        stop,
        plan,
        ".askPanel textarea",
        ".askPanel form button",
      ]);
      if (width === 420 && scale === 2.25) await shot("live-chat-small");
      await click(plan);
    }
  } finally {
    await e(
      "document.documentElement.style.setProperty('--text-scale'," +
        JSON.stringify(reset) +
        ")",
    );
    await size(1440, 900);
  }
}

// A later load supersedes an outstanding suggestion. Let the desk reach
// a known heartbeat before checking for extra calls or unwanted changes.
async function checkSuggestions() {
  const tick = (at) =>
    wait(
      "document.querySelector('.askLive time')?.textContent===" +
        JSON.stringify(at),
    );
  await boot("member=live-advice&stage");
  await open();
  await click(live);
  await until(on);
  await e("sim.held=true;sim.manualPlay(4)");
  await wait("typeof sim.release==='function'");
  assert.match(await e("sim.votes[0].request"), /without changing playback/);
  await e("sim.advance(10);sim.manualPlay(8)");
  await tick("0:10");
  await e("sim.held=false;sim.release()");
  await wait("sim.busy===0");
  await e("sim.advance(10)");
  await tick("0:20");
  assert.equal(await e(clock), "Watching the decks");
  await e("sim.advance(12)");
  await wait(clock + "?.startsWith('Try ')");
  const latest = await e("sim.votes.at(-1)");
  assert.equal(latest.progress.last.length, 2);
  assert.ok(latest.changes.includes("Deck 1 first reached master"));
  await e("sim.advance(95)");
  await tick("2:07");
  assert.deepEqual(
    await e("[sim.votes.length,sim.peak,sim.plans.length,writes.length]"),
    [2, 1, 0, 0],
  );
  await click(stop);
  await until("!(" + on + ")");
  assert.ok(await e("snap.view.board.decks[0].playing"));
}

try {
  await install(liveScene);
  await checkSuggestions();
  await boot("member=live-test&stage");
  await open();
  await click("[data-id=assistant-mode-off]");
  assert.equal(await e(q(live) + ".disabled"), true);
  await click(auto);
  await click(live);
  await until(on);
  await delay(260);
  assert.equal(await e("sim.votes.length"), 0);
  await click(stop);
  await until("!(" + on + ")");
  const start =
    'tool("live",{action:"start",theme:"Night Drive",minutes:' + minutes + "})";
  await send("Run a directed set", start + ',final("Set running")');
  await until("!!" + q(confirm));
  assert.equal(await e(q(confirm) + ".textContent"), "Start Live");
  assert.equal(await e("writes.length"), 0);
  await shot("live-start");
  await click(".askConfirm button:first-child");
  await until("!" + q(confirm));
  assert.equal(await e("writes.length"), 0);
  // Suggestions leave playback with the DJ, even with Auto enabled.
  await click(live);
  await until(on);
  await send("Start the set", start + ',final("Set running")');
  await until("!!" + q(confirm));
  assert.equal(await e(q(confirm) + ".textContent"), "Start Live");
  assert.equal(await e("writes.length"), 0);
  await click(confirm);
  await done("Set running");
  await until(on);
  await wait("sim.votes.length===1");
  assert.equal(await e("sim.votes[0].direction.theme"), "Night Drive");
  await send(
    "Change direction",
    'tool("live",{action:"steer",intent:"Build towards a peak"}),final("Changed direction")',
  );
  await done("Changed direction");
  await wait('sim.votes.some(v=>v.direction.intent==="Build towards a peak")');
  await send(
    "Move the fourth pick up",
    'tool("live",{action:"move",from:4,to:1}),final("Moved up")',
  );
  await done("Moved up");
  await until("sim.votes.length>=3");
  assert.equal(await e("sim.votes.at(-1).choices.length"), 1);
  await click("[data-id=assistant-plan]");
  await shot("live-queue");
  const queued =
    "Array.from(document.querySelectorAll('.askLiveItem strong'),t=>t.textContent)";
  const original = await e(queued);
  assert.ok(original.length >= 5);
  assert.ok(
    await e(`Array.from(document.querySelectorAll('.askLiveItem .askLiveTrack')).every(n=>
    n.checkVisibility({opacityProperty:true,visibilityProperty:true}) && n.getBoundingClientRect().width>80)`),
  );
  await click(".askRun li:nth-child(2) [data-id=assistant-pin]");
  await wait(queued + "[0]===" + JSON.stringify(original[1]));
  await click(".askRun li:first-child [data-id=assistant-skip]");
  await wait(queued + "[0]===" + JSON.stringify(original[0]));
  await click("[data-id=assistant-reinsert]");
  await wait(queued + "[0]===" + JSON.stringify(original[1]));
  const drag = async (title) =>
    e(`(()=>{
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("application/x-selecta-desktop-track",songs.find(s=>s.title===${JSON.stringify(title)}).id);
    const el = document.querySelector('.askRun li');
    for(const name of ["dragover","drop"]) el.dispatchEvent(new DragEvent(name,{bubbles:true,cancelable:true,dataTransfer}));
    return true;
  })()`);
  await drag(original[0]);
  await wait(queued + "[0]===" + JSON.stringify(original[0]));
  await drag("Should stay local");
  await wait("!!document.querySelector('.askRun [role=status]')");
  assert.deepEqual(await e(queued), original);
  await e("document.querySelector('.askRun').scrollTop=0;sim.rate=0.75");
  await wait("sim.plans.length>0", 18000);
  await e("sim.rate=0");
  await wait("!!document.querySelector('.askTimeline')");
  await shot("live-clock");
  const extra = {
    control: "mid",
    deck: 2,
    afterBars: 2,
    bars: 1 / 32,
    to: 0.85,
  };
  await send(
    "Make a midrange dip as well",
    'tool("schedule",{action:"add",moves:[' +
      JSON.stringify(extra) +
      ']}),final("Midrange added")',
  );
  await done("Midrange added");
  assert.equal(await e("sim.plans.at(-1).steps.length"), 5);
  const dip = await e("sim.plans.at(-1).steps[4]");
  assert.notEqual(cueTime(dip.start, true), cueTime(dip.end, true));
  assert.equal(
    await e(
      "document.querySelector('.askTimeline > div:last-child span:nth-child(2)').textContent",
    ),
    cueTime(dip.start, true) + "–" + cueTime(dip.end, true),
  );
  await checkPlanSize();
  await send(
    "Change the dip",
    'tool("schedule",{action:"update",position:5,moves:[' +
      JSON.stringify({ ...extra, to: 0.75 }) +
      ']}),final("Updated dip")',
  );
  await done("Updated dip");
  const adjusted = await e("sim.plans.at(-1).steps[4]");
  assert.equal(adjusted.to, 0.75);
  assert.equal(adjusted.start, dip.start);
  assert.equal(adjusted.end, dip.end);
  await send(
    "Remove it",
    'tool("schedule",{action:"remove",position:5}),final("Removed dip")',
  );
  await done("Removed dip");
  assert.equal(await e("sim.plans.at(-1).steps.length"), 4);
  await send(
    "What is queued?",
    'tool("schedule",{action:"list"}),final("The handoff remains")',
  );
  await done("The handoff remains");
  assert.equal(
    await e("asked.at(-1).context.results[0].result.moves.length"),
    4,
  );
  await size(760, 432);
  await delay(140);
  await shot("live-compact");
  const box = await e("report('.askPanel')");
  const toggleBox = await e("report('" + stop + "')");
  assert.ok(toggleBox.y >= box.y && toggleBox.right <= box.right);
  await size(1440, 900);
  await click(toggle);
  await until("!document.querySelector('.askPanel')");
  // Lose the next model response. The local order still has to finish
  // the set with no repeat, pause or second approval.
  await e("sim.missNext=true;sim.rate=1");
  await wait("sim.end!=null || !(" + on + ")", minutes * 9000 + 15000);
  assert.equal(await e("sim.missNext"), false);
  await wait("!(" + on + ")");
  await e("sim.rate=0");
  await open();
  const report = await e(`({
    note:${clock}, elapsed:(sim.end-sim.start)/48000,peak:sim.peak,
    maxContext:Math.max(...sim.votes.map(v=>JSON.stringify(v).length)),
    unique:new Set(sim.trace.map(t=>t.load).filter(Boolean)).size,
    loads:sim.trace.filter(t=>t.load).length,
    transitions:new Set(sim.plans.filter(p=>p.steps.length===4).map(p=>p.reference.id)).size,
    mistakes:sim.errors,gaps:sim.gaps,decisions:sim.votes.length,
    privateLeak:JSON.stringify(sim.votes).includes("Should stay local"),
    lastHeard:sim.votes.at(-1).progress.last.length,
    playing:snap.view.board.decks.filter(d=>d.playing).length
  })`);
  console.log(report);
  assert.deepEqual(report.mistakes, []);
  assert.equal(report.gaps, 0);
  assert.equal(report.peak, 1);
  assert.equal(report.privateLeak, false);
  assert.equal(report.playing, 0);
  assert.ok(report.maxContext < 24000 && report.lastHeard <= 6);
  assert.ok(Math.abs(report.elapsed - minutes * 60) < 1);
  assert.equal(report.unique, report.loads);
  assert.equal(report.loads, report.transitions + 1);
  assert.ok(report.transitions >= Math.floor(minutes / 2));
  await shot("live-finished");
  await boot("member=live-takeover&stage");
  await open();
  await click(auto);
  await e("sim.held=true");
  await send("Run another set", start + ',final("Second set")');
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Second set");
  await until("typeof sim.release==='function'");
  await e("sim.rate=1");
  await wait("sim.plans.length===1", 16000);
  await e("sim.rate=0;sim.takeover()");
  await wait("!(" + on + ")");
  const changes = await e("writes.length");
  await e("sim.release()");
  await delay(230);
  assert.equal(await e("writes.length"), changes);
  assert.equal(await e("sim.votes.length"), 1);
  await shot("live-takeover");
  await boot("member=live-delayed&stage");
  await open();
  await click(auto);
  await e("sim.holdPlan=true;sim.short=1");
  await send(
    "Test a late plan",
    start + ',final("Started after short sample")',
  );
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Started after short sample");
  assert.equal(await e("sim.trace.filter(t=>t.load).length"), 2);
  assert.equal(
    await e(
      "writes.flatMap(w => w.actions ?? []).filter(a=>a.op==='play').length",
    ),
    1,
  );
  await e("sim.rate=1");
  await wait("typeof sim.submit==='function'", 16000);
  await e("sim.rate=0");
  await click(stop);
  await wait("!(" + on + ")");
  await e("sim.submit()");
  await wait("sim.errors.some(msg=>msg.includes('Stale plan'))");
  assert.equal(await e("sim.plans.length"), 0);
  assert.equal(await e(on), false);
  await boot("member=live-plan&decks=2");
  await e(
    "snap.room.online=true;snap.view.board.decks[0].playing=true;snap.token++",
  );
  await open();
  await click(auto);
  await send(
    "Prepare a fade",
    'tool("schedule",{action:"set",referenceDeck:1,moves:[{deck:1,control:"fader",afterBars:3,bars:5,to:0.3}]}),final("One fade queued")',
  );
  await done("One fade queued");
  await until(on);
  await click("[data-id=assistant-mode-off]");
  await until("sim.status.state==='cancelled'");
  assert.equal(await e(q(live) + ".disabled"), true);
  await e("sim.advance(30)");
  assert.equal(await e("snap.view.board.decks[0].fader"), 1);
  await click(auto);
  await click(live);
  await wait("sim.votes.length===1");
  await wait(clock + "?.includes('Try ')");
  await e("snap.room.role='dj-1';snap.token++");
  await wait("!(" + on + ")");
  await e("snap.room.role='solo';sim.failStop=true;snap.token++");
  await delay(150);
  await send(
    "Schedule another move",
    'tool("schedule",{action:"set",referenceDeck:1,moves:[{deck:1,control:"low",afterBars:3,bars:3,to:0.3}]}),final("Last plan queued")',
  );
  await done("Last plan queued");
  await until(on);
  await click(stop);
  await wait(clock + "?.includes('confirm Stop')");
  await e("sim.advance(13)");
  assert.equal(await e("sim.status.state"), "expired");
  console.log(
    "Live opt-in, queue steering, mixer timing, hidden panel, stale advice, late submission, expiry and takeover passed.",
  );
} catch (error) {
  console.log(
    await e(`[document.querySelector(".askPanel")?.innerText.slice(-720),window.sim?.errors.slice(-4),window.sim?.status,
  window.sim?.trace.slice(-5),window.asked?.at(-1)?.context?.results?.at(-1),window.sim?.votes.length,window.snap?.view.at/48000]`),
  );
  console.log(edge.logs.slice(-4));
  await shot("live-failure");
  throw error;
} finally {
  await dispose();
}
