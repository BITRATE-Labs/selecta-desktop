// Move and remove markers through Ask, with the phrase math of the real desk
// replaced by the same rule: an edit hides its original and adds its own.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-markers");
const { install, e, until, shot, dispose, edge } = desk;
const { q, send, done, confirm, click, boot, open, choose } =
  chatControls(desk);
const beat = (60 * 48000) / 174;
const at = (n) => Math.round(n * beat);
const s = (n) => Math.round((at(n) * 10000) / 48000) / 10000;
const setup =
  scene +
  `
{
  const beat=60*48000/174, at=n=>Math.round(n*beat), t=songs[0];
  // Build 2 of 2, then a drop of eleven phrases whose lines sit 32 beats on.
  const found=window.found=[
    {at:at(64),kind:"phrase",origin:"detected"},{at:at(128),kind:"phrase",origin:"detected"},
    {at:at(160),kind:"drop",origin:"detected"},
    ...Array.from({length:10},(_,i)=>({at:at(192+64*i),kind:"phrase",origin:"detected"})),
    {at:at(832),kind:"break",origin:"detected"},
  ];
  t.marks={...t.marks,grid:0,drop:0};
  t.primary_drop=at(160);
  t.phrases=structuredClone(found);
  window.resolve=edits=>{
    const gone=edits.flatMap(e=>e.original?[e.original.at]:[]);
    const own=edits.flatMap(e=>e.replacement?[e.replacement]:[]);
    return [...found.filter(p=>!gone.includes(p.at)&&!own.some(o=>Math.abs(o.at-p.at)<beat)),...own].sort((a,b)=>a.at-b.at);
  };
  window.offers=[];
  window.addEventListener("undo-offer",e=>offers.push(e.detail));
  const api=window.__TAURI_INTERNALS__,original=api.invoke;
  window.edits=null;
  api.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(cmd==="request"&&r.cmd==="cues"&&r.action==="phrases"&&r.library){
      writes.push(r);
      if(window.ignore)return null;
      window.edits=r.phrases;
      t.phrases=resolve(r.phrases);
      const drops=t.phrases.filter(p=>p.kind==="drop").map(p=>p.at);
      t.primary_drop=drops.includes(r.primary_drop)?r.primary_drop:drops[0];
      catalog.local[t.id]={...catalog.local[t.id],phrases:r.phrases,primary_drop:r.primary_drop,phrase_anchor:r.phrase_anchor};
      snap.token++;
      return null;
    }
    return original(cmd,a);
  };
}
`;
const rows = () =>
  e(
    `songs[0].phrases.map(p=>[Math.round(p.at/${beat}*100)/100,p.kind]).filter(([n,k])=>k!=="phrase"||n===160)`,
  );
const last = () => e("asked.at(-1).context.results.at(-1).result");
const find = 'tool("search",{query:"Calibration One"}),';
const set = (args) => `${find}tool("set_drop",${JSON.stringify(args)}),`;
const marker = (args) =>
  `tool("marker",${JSON.stringify({ track: "t1", ...args })}),`;
const inspect = 'tool("inspect",{track:"t1"}),';
const end = 'final("End of test")';
let n = 0;
async function prepare(mode = "auto") {
  await boot("member=markers-" + ++n);
  await open();
  if (mode !== "ask") await choose(mode);
}
async function ask(question, steps) {
  const before = await e("writes.length");
  await send(question, steps + end);
  await done("End of test");
  await until(
    '!document.querySelector(".askStatus")&&!!document.querySelector(".askPanel form button:disabled")',
  );
  return (await e("writes.length")) - before;
}
const original = [
  [160, "drop"],
  [832, "break"],
];

try {
  await install(setup);
  // "Move the drop marker by 32": one edit, one receipt, one Undo.
  await prepare();
  const by = { track: "t1", by: 32 };
  assert.equal(await ask("move the drop marker by 32", set(by)), 1);
  assert.equal(await e("!!" + q(confirm)), false);
  assert.deepEqual(await rows(), [
    [160, "phrase"],
    [192, "drop"],
    [832, "break"],
  ]);
  const moved = await last();
  assert.deepEqual(moved.moved, {
    kind: "drop",
    from: s(160),
    to: s(192),
    beats: 32,
  });
  assert.equal(moved.now.primaryDrop, s(192));
  assert.deepEqual(
    moved.now.sections.map((p) => [p.section, p.from, p.phrases]),
    [
      ["Build", s(64), 2],
      ["Drop", s(192), 10],
    ],
  );
  assert.equal(await e('document.querySelectorAll(".askReceipt").length'), 1);
  assert.match(
    await e(q(".askReceipt") + ".innerText"),
    /Move drop 55\.2s → 66\.2s/,
  );
  await shot("moved-drop");
  assert.equal(await e("offers.length"), 1);
  await e("offers[0].undo()");
  assert.deepEqual(await rows(), original);
  assert.equal(await e("songs[0].primary_drop"), at(160));

  // Undo also works by asking, long after the message is gone.
  assert.equal(
    await ask("make it 32 earlier", set({ track: "t1", by: -32 })),
    1,
  );
  assert.deepEqual((await rows())[0], [128, "drop"]);
  assert.equal(
    await ask("undo that", 'tool("marker",{track:"t1",action:"undo"}),'),
    1,
  );
  assert.deepEqual(await rows(), original);
  assert.equal(await ask("undo again", 'tool("marker",{action:"undo"}),'), 0);
  assert.match((await last()).error, /no marker edit/);

  // The reported sequence: two drops, then "get rid of the old one".
  await prepare();
  const both = { track: "t1", action: "add", by: 32 };
  assert.equal(await ask("the drop is 32 too early, keep both", set(both)), 1);
  assert.deepEqual(await rows(), [
    [160, "drop"],
    [192, "drop"],
    [832, "break"],
  ]);
  assert.equal(
    await ask(
      "get rid of the old one then",
      find + inspect + marker({ action: "remove", at: s(160) }),
    ),
    1,
  );
  assert.equal(await e("!!" + q(confirm)), false);
  assert.deepEqual(await rows(), [
    [192, "drop"],
    [832, "break"],
  ]);
  assert.equal((await last()).now.primaryDrop, s(192));

  // Both in one request, without inspecting in between. This used to be
  // refused and then reported as a failed edit.
  await prepare();
  assert.equal(
    await ask(
      "add one 32 later and remove the early one",
      find +
        inspect +
        marker({ action: "add", at: s(200), kind: "phrase" }) +
        marker({ action: "remove", at: s(160) }),
    ),
    2,
  );
  assert.equal((await last()).error, undefined);
  // One Undo for the whole request.
  await e("offers.at(-1).undo()");
  assert.deepEqual(await rows(), original);

  // Any marker: a break, by bars, as one edit.
  assert.equal(
    await ask(
      "the break is 8 bars late",
      find +
        inspect +
        marker({ action: "move", at: s(832), by: -8, unit: "bar" }),
    ),
    1,
  );
  assert.deepEqual((await rows()).at(-1), [800, "break"]);
  await e("offers.at(-1).undo()");
  assert.deepEqual(await rows(), original);

  // An edit the desk accepted but did not keep: say what is there.
  await e("window.ignore=true;0");
  assert.equal(await ask("move the drop by 32", set(by)), 1);
  assert.match(
    (await last()).error,
    /now has no drop at 66\.2069s and still a drop at 55\.1724s.*primary drop at 55\.1724s/,
  );
  await e("window.ignore=false;0");

  // Clearing everything one by one still asks from the third on.
  await prepare();
  const remove = (n) => marker({ action: "remove", at: s(n) });
  await send(
    "clear all the markers",
    find + inspect + [64, 128, 192, 256].map(remove).join("") + end,
  );
  await until("!!" + q(confirm));
  assert.equal(await e("writes.length"), 2);
  assert.equal(await e(q(confirm) + ".textContent"), "Confirm removal");
  await click(".askConfirm button");
  await done("Cancelled");
  assert.equal(await e("writes.length"), 2);
  await e("offers.at(-1).undo()");
  assert.equal(await e("songs[0].phrases.length"), await e("found.length"));

  // Ask every time asks once for a move.
  await prepare("ask");
  await send("move the drop by 32", set(by) + end);
  await until("!!" + q(confirm));
  assert.match(
    await e(q(".askConfirm") + ".innerText"),
    /Move drop 55\.2s → 66\.2s/,
  );
  await click(confirm);
  await done("End of test");
  await delay(100);
  assert.equal(await e("writes.length"), 1);
  assert.equal(await e("!!" + q(confirm)), false);

  // Dashes never reach the screen.
  await send("thanks", 'final("Moved — the drop is at 66.2s.")');
  await done("Moved, the drop is at 66.2s.");
  console.log(
    "One-step moves, removals, one Undo per request, readback, bulk limit and wording passed.",
  );
} catch (error) {
  console.log(
    await e(
      '[window.writes?.length,window.asked?.at(-1)?.context?.results?.at(-1)?.result,document.querySelector(".askPanel")?.innerText.slice(-430)]',
    ).catch(String),
  );
  console.log(edge.logs.slice(-5));
  await shot("assistant-markers-failure").catch(() => {});
  throw error;
} finally {
  await dispose();
}
