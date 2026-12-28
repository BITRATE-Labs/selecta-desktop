// Exercise live totals through the actual library, including worker sorting.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const session = await openDesk("recording-plays");
try {
  const { install, navigate, e, until, shot } = session;
  await install(
    mock +
      `
    const [a,b,c]=songs;
    a.path="a.mp3";b.path="b.flac";c.path="c.wav";
    const track=PlayCount=>({fields:{PlayCount},cues:[],markers:[],tempos:[],issue:""});
    catalog.linked.items={[a.id]:track("3"),[b.id]:track("8")};
    catalog.playlists[0].ids=[b.id,a.id,a.id];
    const invoke=__TAURI_INTERNALS__.invoke;
    __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
      const result=await invoke(cmd,args);
      if(cmd==="request" && args.req.cmd==="library")return {
        ...result,recording_matches:[[a.id,b.id]],totals:{[a.id]:4,[b.id]:2,[c.id]:18}
      };
      return result;
    };
    window.inPane=q=>document.querySelector('[data-pane="0"] '+q);
    window.plays=()=>[...document.querySelectorAll('[data-pane="0"] .song .plays')].map(e=>Number(e.textContent));
    window.playCopy=()=>{snap.recent=[[a.id,6]];snap.token++};
  `,
  );
  await navigate("empty&library=1200");
  const click = async (q) => {
    await until("!!" + q);
    await e(q + ".click()");
  };
  await until("!!window.inPane && !!inPane('.song .copyCount')");
  if (!(await e("!!inPane('[data-id=sort-plays]')"))) {
    await click("inPane('[data-id=columns]')");
    await click("document.querySelector('[data-id=field-plays]')");
    await click("document.querySelector('[data-id=close-columns]')");
  }
  await click("inPane('[data-id=sort-plays]')");
  await until("plays()[0]===18 && plays()[1]===17");
  await e("playCopy()");
  await until(
    "plays()[0]===19 && plays()[1]===18 && !!inPane('.song.played .copyCount')",
  );
  await shot("grouped");
  await click("inPane('[data-source=mine-1]')");
  await until("plays().length===3");
  assert.deepEqual(await e("plays()"), [19, 19, 19]);
  assert.equal(await e("!!inPane('.song:not(.played)')"), false);
  await shot("playlist");
  console.log(
    "The alternate file advanced the recording, re-sorted All tracks, and kept three playlist rows.",
  );
} finally {
  await session.dispose();
}
