// Run after npm run build. Ask lists the marked mixes and favorites one.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-mixes");
const { install, e, until, shot, dispose } = desk;
const { q, click, send, done, confirm, boot, open } = chatControls(desk);
const setup =
  scene +
  `
window.saved=()=>JSON.parse(localStorage.getItem("selecta-mix-marks-v1")??"[]");
localStorage.setItem("selecta-mix-marks-v1",JSON.stringify([
  [{id:songs[0].id,at:48000,when:2000},{id:songs[1].id,at:96000,when:2000}],
  [{id:songs[0].id,at:0},{id:songs[2].id,at:0}],
]));
`;
const star = (action, text) =>
  send(
    text,
    `tool("mixes",{action:"list"}),tool("mixes",{action:"${action}",mix:"m1"}),final("Finished.")`,
  );
const starred = () => e("saved().map(g=>g.every(p=>p.favorite===true))");
try {
  await install(setup);
  await boot();
  await open();
  await star("favorite", "Favorite my last marked mix");
  await until("!!" + q(confirm));
  assert.deepEqual(await starred(), [false, false]);
  await shot("ask");
  await click(confirm);
  await done("Finished.");
  assert.deepEqual(await starred(), [true, false]);
  await until(`!!document.querySelector('[data-source="mixes"]')`);
  await star("unfavorite", "Take it out again");
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Finished.");
  assert.deepEqual(await starred(), [false, false]);
  console.log("Ask lists, favorites and unfavorites a mix");
} finally {
  await dispose();
}
