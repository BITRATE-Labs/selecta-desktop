// Run each handoff on a fresh virtual desk. No wall-clock music playback.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-mix");
const { install, e, until, shot, dispose, edge } = desk;
const { q, click, send, done, confirm, boot, open } = chatControls(desk);
const setup =
  scene +
  `
  window.mixPairs=[];
  window.outgoing=snap.view.board.decks[0];
  window.incoming=snap.view.board.decks[1];
  outgoing.playing=true;
  incoming.low=0;
  window.arrive=()=>{
    outgoing.pos=66*48000;
    incoming.pos=94*48000;
    snap.token++;
  };
`;
const request =
  'tool("align",{sourceDeck:1,targetDeck:2,sourceAt:66,targetAt:94,transition:"bass_swap"}),final("End of test")';
async function prepare(name) {
  await boot("member=mix-" + name);
  await open();
  await send("Line up the drops and swap bass", request);
  await until("!!" + q(confirm));
  assert.match(await e(q(".askConfirm") + ".innerText"), /66s.*94s/);
  assert.equal(await e("writes.length"), 0);
}
async function start() {
  await click(confirm);
  await until("incoming.playing");
  await delay(130);
  assert.equal(await e("mixPairs.length"), 0);
}
try {
  await install(setup);
  await prepare("ready");
  await shot("assistant-align");
  await start();
  const move = await e("writes[0].actions[0]");
  assert.equal(move.op, "align_point");
  assert.equal(move.align.at, 66 * 48000);
  assert.equal(move.value, 94 * 48000);
  assert.deepEqual(move.expected_mix, [1, 1, 1, 0]);
  await e("arrive()");
  await done("End of test");
  const commands = await e("mixPairs");
  assert.equal(commands.length, 1);
  assert.equal(commands[0].next_beat, false);
  assert.equal(commands[0].on, 1);
  assert.equal(commands[0].action, "bass");
  assert.deepEqual(
    commands[0].decks.map(([side]) => side),
    [0, 1],
  );
  assert.equal(await e('document.querySelectorAll(".askReceipt").length'), 2);

  await prepare("takeover");
  await e("outgoing.fader=0.5; snap.token++");
  await delay(170);
  await click(confirm);
  await done("End of test");
  assert.equal(await e("writes.length"), 0);
  assert.equal(await e("mixPairs.length"), 0);

  await prepare("manual");
  await start();
  await e("incoming.low=0.7; arrive()");
  await done("End of test");
  assert.equal(await e("mixPairs.length"), 0);
  const partial = await e("asked.at(-1).context.results.at(-1).result");
  assert.match(partial.error, /mix changed/);
  assert.equal(partial.completed.length, 1);
  assert.match(partial.completed[0], /Aligned/);

  await prepare("stopped");
  await start();
  await click(".askStatus button");
  await done("Stopped");
  await e("arrive()");
  await delay(150);
  assert.equal(await e("mixPairs.length"), 0);
  assert.equal(await e("asked.length"), 1);
  assert.match(await e(q(".askReceipt") + ".innerText"), /Aligned/);
  await send(
    "Swap bass on the next beat",
    'tool("bass_swap",{sourceDeck:1,targetDeck:2}),final("Swap sent")',
  );
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Swap sent");
  assert.deepEqual(await e("mixPairs.map(p=>p.next_beat)"), [true]);
  console.log(
    "Matched timestamps, bass timing, fader takeover, manual EQ and Stop passed.",
  );
} catch (error) {
  console.log(
    await e(
      '[window.audit?.slice(-4), window.asked?.at(-1)?.context?.results?.at(-1)?.result,document.querySelector(".askPanel")?.innerText.slice(-430)]',
    ),
  );
  console.log(edge.logs.slice(-5));
  await shot("assistant-mix-failure");
  throw error;
} finally {
  await dispose();
}
