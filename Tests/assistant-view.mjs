// Exercise the production bundle through the same account and request bridge
// as a live desk. Only the local desk replies and model decisions are scripted.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";
import { checkClear, clearChat } from "./assistant-clear.mjs";
import { checkControls } from "./assistant-controls.mjs";

const desk = await openDesk("assistant");
const { install, e, until, call, size, shot, dispose, edge } = desk;
const { q, click, send, done, toggle, confirm, boot, open } =
  chatControls(desk);
try {
  await install(scene);
  await boot("ordinary");
  await delay(240);
  assert.equal(await e("!!" + q(toggle)), false);
  assert.equal(await e('audit.includes("assistant_access")'), false);
  await boot("denied");
  await until('audit.includes("assistant_access")');
  assert.equal(await e("!!" + q(toggle)), false);
  await boot("member=test-owner");
  const bounds = () =>
    e(`(() => {
    const button = ${q(toggle)};
    const {x, y, width, height} = button.getBoundingClientRect();
    const fills = [...button.querySelectorAll("[data-mark] rect")].map(b=>b.getAttribute("fill"));
    return { x, y, width, height, colors: new Set(fills).size };
  })()`);
  await until("!!" + q(toggle));
  await delay(200);
  const idle = await bounds();
  assert.equal(idle.colors, 4);
  await open();
  assert.deepEqual(await bounds(), idle);
  assert.ok(await e(q(clearChat) + ".disabled"));
  await shot("assistant-empty");
  assert.equal(await e('!!document.querySelector(".askPrivacy")'), false);
  await send(
    "Find both calibration tracks",
    `tool("search",{query:"Calibration"}),final("Two local matches.",["t1","t2","made-up"])`,
  );
  await done("Two local matches.");
  assert.equal(await e('document.querySelectorAll(".askTrack").length'), 2);
  assert.equal(
    await e('JSON.stringify(asked).includes("Should stay local")'),
    false,
  );
  assert.equal(await e('JSON.stringify(asked).includes("x.wav")'), false);
  const drag = await e(`(()=>{
    const card=document.querySelector(".askTrack");
    const d=new DataTransfer();
    card.dispatchEvent(new DragEvent("dragstart",{bubbles:true,dataTransfer:d}));
    return [card.draggable,d.getData("application/x-selecta-desktop-track")===songs[0].id];
  })()`);
  assert.deepEqual(drag, [true, true]);
  await e(
    q(".askTrack span") +
      '.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1}))',
  );
  assert.equal(await e("writes.length"), 0);
  await e(
    q(".askTrack span") +
      '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:230,clientY:180}))',
  );
  await until('!!document.querySelector(".trackOptions [data-load]")');
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  await until('!document.querySelector(".trackOptions")');
  for (const [w, h] of [
    [1366, 768],
    [760, 432],
    [1920, 1080],
  ]) {
    await size(w, h);
    await delay(200);
    const box = await e('report(".askPanel")');
    assert.ok(box.x >= 0 && box.y >= 0 && box.right <= w && box.bottom <= h);
    await shot("assistant-results-" + w);
    const close = await e('report("[aria-label=\\"Hide assistant\\"]")');
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type,
        x: close.left + close.width / 2,
        y: close.top + close.height / 2,
        button: "left",
        clickCount: 1,
      });
    await until('!document.querySelector(".askPanel")');
    const closed = await bounds();
    await open();
    assert.deepEqual(await bounds(), closed, "stable Ask button at " + w);
  }
  assert.deepEqual(
    await e(
      `Array.from(document.querySelectorAll(".askRate button[aria-pressed]"),b=>[b.querySelector('svg')?.getAttribute('width'),b.getAttribute("aria-label")])`,
    ),
    [
      ["14", "Helpful"],
      ["14", "Missed it"],
    ],
  );
  await e(
    'Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.copied=text}}})',
  );
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 30, y: 30 });
  await until(
    'getComputedStyle(document.querySelector(".askCopy")).opacity==="0"',
  );
  const reply = await e('report(".askExchange p:not(.askQuestion)")');
  await call("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: reply.x + 5,
    y: reply.y + 4,
  });
  await until(
    'getComputedStyle(document.querySelector(".askCopy")).opacity==="1"',
  );
  await shot("assistant-hover");
  await click(".askCopy");
  await until('window.copied==="Two local matches."');
  await click('.askRate button[aria-label="Missed it"]');
  assert.equal(
    await e(
      'document.querySelector(".askRate button[aria-pressed=true]").ariaLabel',
    ),
    "Missed it",
  );
  await click(".askRate button");
  await shot("assistant-feedback");
  await e('fill(".askFeedback textarea","Use these versions")');
  await click(toggle);
  await open();
  assert.equal(
    await e(
      'document.querySelector(".askRate button").getAttribute("aria-pressed")',
    ),
    "true",
  );
  const ready = await bounds();
  await send(
    "Put them in a test playlist",
    `tool("playlist",{action:"create",name:"Rehearsal",tracks:["t1","t2"]}),final("Saved the playlist.")`,
  );
  await until("!!" + q(confirm));
  assert.equal(await e("writes.length"), 0);
  assert.deepEqual(await bounds(), ready);
  assert.ok(await e(q(toggle) + '.hasAttribute("data-review")'));
  await shot("assistant-review");
  await click(".askConfirm button");
  await done("Cancelled");
  assert.equal(await e("writes.length"), 0);
  await send(
    "Turn off smart deck loading",
    `tool("settings",{query:"smart deck"}),tool("setting",{key:"smart_load",value:false}),final("Smart loading is off.")`,
  );
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Smart loading is off.");
  assert.equal(await e("setting"), false);
  await send(
    "Listen to the first drop",
    `tool("inspect",{track:"t1"}),tool("listen",{track:"t1",starts:[60,121],duration:10}),tool("marker",{track:"t1",action:"verify",at:66,evidence:"A clear impact at the marker."}),final("I checked the drop.")`,
  );
  await until("!!" + q(confirm));
  assert.equal(await e("asked.some(r=>r.clips.length)"), false);
  await click(confirm);
  await done("I checked the drop.");
  assert.deepEqual(
    await e(
      "asked.filter(r=>r.clips.length).map(r=>[r.approved,r.clips.map(c=>c.at)])",
    ),
    [[true, [2880000, 5808000]]],
  );
  assert.equal(await e('!!document.querySelector(".askReviews")'), true);
  await send(
    "Which markers have you checked?",
    'tool("inspect",{track:"t1"}),final("One review.")',
  );
  await done("One review.");
  assert.equal(
    await e("asked.at(-1).context.results[0].result.markers.rows[0].reviewed"),
    "A clear impact at the marker.",
  );
  await send(
    "Seek to the drop",
    `tool("control",{deck:1,action:"seek",value:66}),final("The desk changed.")`,
  );
  await until("!!" + q(confirm));
  await e("snap.view.board.decks[0].rev++;snap.token++");
  await delay(200);
  await click(confirm);
  await done("The desk changed.");
  assert.equal(await e('writes.filter(r=>r.op==="assistant_moves").length'), 0);
  await send("Wait for me", '"wait"');
  await until("!!window.respond");
  assert.ok(await e(q(toggle) + '.hasAttribute("data-busy")'));
  assert.ok(await e(q(clearChat) + ".disabled"));
  assert.deepEqual(await bounds(), ready);
  await click(".askStatus button");
  await done("Stopped");
  await e('respond(tool("control",{deck:1,action:"play"}))');
  await delay(100);
  assert.equal(await e("!!" + q(confirm)), false);
  await boot("member=second-owner");
  await open();
  assert.equal(await e("!!" + q(".askExchange")), false);
  await boot("member=test-owner");
  await open();
  assert.ok(
    await e(
      'document.querySelector(".askLog").textContent.includes("Two local matches.")',
    ),
  );
  await checkClear(desk);
  await e("window.granted=false;window.dispatchEvent(new Event('online'))");
  await until("!" + q(toggle));
  assert.equal(await e("!!" + q(".askPanel")), false);
  await boot("member=draft-operator");
  await open();
  await e(`localStorage.setItem("selecta-reviewed-sets-v1", JSON.stringify([
    {name:"Run A",mode:"Practice",frames:200,start:0,end:200,gap:1,edge:0,minimum:1,
    accepted:[],started:Date.now(),pairs:[],tracks:[songs[14].id,songs[15].id,songs[2].id]}
  ]))`);
  await send(
    "Build a set from the practice track",
    `tool("build_set",{theme:songs[14].title,count:2}),final("Two for the draft",["t1","t2"])`,
  );
  await done("Two for the draft");
  const draft = await e("asked.at(-1).context.results.at(-1).result");
  assert.deepEqual(
    draft.rows.map((r) => r.loadDays),
    [1, 1],
  );
  assert.equal(draft.rows[1].loadedNearTheme, true);
  assert.equal(draft.rows[1].title, await e("songs[15].title"));
  assert.doesNotMatch(JSON.stringify(draft), /Should stay local|Run A|started/);
  await e('localStorage.removeItem("selecta-reviewed-sets-v1")');
  await boot("review&member=review-operator");
  await open();
  await send(
    "Review the first two markers",
    `tool("inspect",{track:"t1"}),tool("listen",{track:"t1",starts:[61,120],duration:10}),tool("verify_markers",{track:"t1",findings:[{at:66,kind:"drop",evidence:"A sharp onset."},{at:125,kind:"break",evidence:"Percussion stops."}]}),final("Checked both.")`,
  );
  await until("!!" + q(confirm));
  await click("[data-id=assistant-audio-once]");
  await done("Checked both.");
  assert.match(await e(q(".askReviews") + ".innerText"), /2 markers reviewed/);
  await send(
    "Listen and adjust the first drop",
    `tool("inspect",{track:"t1"}),tool("listen",{track:"t1",starts:[61,89],duration:10}),tool("marker",{track:"t1",action:"move",at:66,to:94,kind:"drop",evidence:"The later impact begins the main section."}),final("Drop moved.")`,
  );
  await until("!!" + q(confirm));
  await click(confirm);
  await until(
    'document.querySelector(".askConfirm")?.innerText.includes("Move drop")',
  );
  assert.equal(await e("writes.length"), 0);
  await click(confirm);
  await done("Drop moved.");
  assert.equal(await e("writes.at(-1).primary_drop"), 94 * 48000);
  assert.equal(await e("writes.at(-1).phrase_anchor"), 94 * 48000);
  assert.deepEqual(
    await e(
      "writes.at(-1).phrases.map(p=>p.replacement.at/48000).sort((a,b)=>a-b)",
    ),
    // The old start stays as a plain phrase line.
    [66, 94, 125],
  );
  await send(
    "Check the saved markers",
    'tool("inspect",{track:"t1"}),final("Two saved markers.")',
  );
  await done("Two saved markers.");
  assert.deepEqual(
    await e(
      "asked.at(-1).context.results[0].result.markers.rows.map(p=>[p.at,p.reviewed??null])",
    ),
    [
      [66, null],
      [94, "The later impact begins the main section."],
      [125, "Percussion stops."],
    ],
  );
  await boot("stage&member=stage-operator");
  await open();
  const stagePlan = `tool("search",{query:"calibration"}),tool("load",{tracks:["t1","t2","t3"],decks:[1,2,3],phrasesBeforeDrop:1,playTogether:true})`;
  await send(
    "Load three tracks before their drops and start together",
    stagePlan + ',final("Loading cancelled.")',
  );
  await until("!!" + q(confirm));
  await e(
    "Object.assign(snap.view.board.decks[1],{id:songs[0].id,length:100,rev:4,fader:0});snap.token++",
  );
  await delay(200);
  await click(confirm);
  await done("Loading cancelled.");
  assert.equal(await e("writes.length"), 0);
  await e(
    "Object.assign(snap.view.board.decks[1],{id:blank,length:0,rev:5,fader:1});snap.token++",
  );
  await delay(200);
  await send(
    "Stage those tracks one phrase early and play together",
    stagePlan + ',final("Started all three.")',
  );
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Started all three.");
  const ops = await e("writes.map(r=>r.op||r.cmd)");
  assert.deepEqual(ops, [
    "control",
    "control",
    "control",
    "assistant_moves",
    "play_all",
  ]);
  assert.ok(
    await e(
      "writes.slice(0,3).every(r=>r.change.empty_only&&!r.change.replace_before&&!r.change.mute_on_load)",
    ),
  );
  assert.deepEqual(await e("writes.at(-1).decks.map(d=>d[0])"), [0, 1, 2]);
  const positions = await e("writes.at(-2).actions.map(a=>a.value)");
  assert.deepEqual(
    positions,
    Array(3).fill(Math.round((66 - (64 * 60) / 174) * 48000)),
  );
  await checkControls(desk);
  console.log(
    "Assistant membership, Smart Load, controls, approvals, excerpts, takeover, Stop, persistence and grouped playback passed.",
  );
} catch (error) {
  console.log(
    await e(
      `[window.audit?.slice(-8),window.asked?.at(-1)?.context?.results?.at(-1)?.result?.error,document.querySelector(".askPanel")?.innerText.slice(-450)]`,
    ),
  );
  console.log(edge.logs.slice(-4));
  await shot("assistant-failure");
  throw error;
} finally {
  await dispose();
}
