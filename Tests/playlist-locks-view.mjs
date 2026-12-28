import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, dispose, shot } =
  await openDesk("playlist-locks");
const fixture =
  mock +
  `
catalog.private_tracks=[id(0),id(1),id(2)];
catalog.private_lists=["mine-2"];
catalog.playlists[0].ids=[id(0),id(0),id(1),id(2),id(3)];
catalog.playlists[1].ids=[id(2)];
const invokeBefore=window.__TAURI_INTERNALS__.invoke;
window.unlocked=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if(a?.req?.cmd==="privacy"){
   unlocked.push(a.req);
   if(unlocked.length===1)throw Error("Playlist changed. Review the track locks again.");
   return null;
 }
 return invokeBefore(cmd,a);
};
window.menu=list=>document.querySelector('[data-list="'+list+'"]').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:165,clientY:503}));
window.button=name=>document.querySelector('[data-id="'+name+'"]');
`;
const click = async (k) => {
  await until('!!button("' + k + '")');
  await e('button("' + k + '").click()');
};
try {
  await install(fixture);
  await navigate("library=12");
  await until("!!document.querySelector('[data-list=mine-1]')");
  await e('menu("mine-1")');
  await click("unlock-tracks");
  await until('!!button("cancel-unlock")');
  const text = await e(
    'document.querySelector(".unlockTracks").closest("dialog").innerText',
  );
  assert.match(text, /Unlock 2 tracks/);
  assert.match(text, /1 other track stays private/);
  await shot("confirm");
  await click("cancel-unlock");
  assert.deepEqual(await e("unlocked"), []);
  await e('menu("mine-1")');
  await click("unlock-tracks");
  await click("confirm-unlock");
  await until("!!document.querySelector('.unlockTracks [role=alert]')");
  await click("confirm-unlock");
  await until("!document.querySelector('.unlockTracks')");
  assert.deepEqual(
    await e("unlocked.map(r=>[r.key,r.action,r.private,r.ids])"),
    Array(2).fill([
      "mine-1",
      "unlock_tracks",
      false,
      ["1".repeat(64), "2".repeat(64)],
    ]),
  );
  await e('menu("mine-2")');
  await until('!!button("private-list")');
  assert.equal(await e('!!button("unlock-tracks")'), false);
  console.log(
    "Exact locked tracks only, cancel, failure, retry and private list passed",
  );
} finally {
  await dispose();
}
