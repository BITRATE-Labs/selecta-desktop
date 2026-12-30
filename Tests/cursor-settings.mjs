// The three cursor controls must stay independent in a live room.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { controls } from "../web/cdp.mjs";

const { e, install, call, size, shot, until, navigate, dispose, edge } =
  await openDesk("cursor-settings");
const pointer = controls(edge.page);
const press = async (id) => {
  await until("!!ctrl(" + JSON.stringify(id) + ")?.offsetWidth");
  await pointer.click('[data-id="' + id + '"]');
};
const friend = '!!document.querySelector(".friendPointer:not([hidden])")';
const moving = () =>
  call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 138, y: 240 });
const idle = async () => {
  const count = await e("traffic.length");
  await moving();
  await delay(540);
  assert.equal(await e("traffic.length"), count, "Private movements were sent");
};
try {
  await install(
    mock +
      `
    joinRoom();
    window.ctrl=id=>document.querySelector('[data-id="'+id+'"]');
    window.traffic=[];
    window.changes=[];
    window.refresh=()=>{
      snap.token++;
      dispatchEvent(new Event("desk-changed"));
    };
    window.policy=on=>{
      snap.room.group.settings.cursors=on;
      refresh();
    };
    policy(true);
    snap.room.group.pointers=[{role:"dj-2",target:0,x:500,y:500,click:false,pulse:0,seq:1,places:[[0,500,500]]}];
    const inner=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      const req=a?.req;
      if(req?.cmd==="pointer"){traffic.push(req.point);return null;}
      if(req?.cmd==="manage"&&req.change.action==="cursors"){
        changes.push(req.change.enabled);
        policy(req.change.enabled);
        return null;
      }
      return inner(cmd,a);
    };
  `,
  );
  await navigate("library=40");
  await until(friend);
  await moving();
  await until("!!traffic.at(-1)?.places.length");
  await press("room");
  await until('!!ctrl("room-pointers")');
  await press("room-pointers");
  await until('!!ctrl("room-allow-cursors")?.offsetWidth');
  await shot("owner");
  await press("show-room-cursors");
  await until("!(" + friend + ")");
  await e("traffic.length=0");
  await moving();
  await until("!!traffic.at(-1)?.places.length");
  await press("share-my-cursor");
  await until("traffic.at(-1)?.places.length===0");
  await idle();
  await press("show-room-cursors");
  await until(friend);
  await idle();
  assert.deepEqual(await e("changes"), []);
  await press("share-my-cursor");
  await moving();
  await until("!!traffic.at(-1)?.places.length");
  await press("room-allow-cursors");
  await until('!ctrl("room-allow-cursors").checked && !(' + friend + ")");
  await until("traffic.at(-1)?.places.length===0");
  await idle();
  assert.equal(
    await e(
      'ctrl("share-my-cursor").checked&&ctrl("show-room-cursors").checked',
    ),
    true,
  );
  await press("room-allow-cursors");
  await until(friend);
  await moving();
  await until("!!traffic.at(-1)?.places.length");
  assert.deepEqual(await e("changes"), [false, true]);
  // A clock without the option still allows both personal preferences.
  await e("policy(undefined)");
  await until('!ctrl("room-allow-cursors")&&!!ctrl("show-room-cursors")');
  await e('snap.room.group.people[0].access="member";policy(false)');
  await until(
    '!!document.querySelector(".cursorPolicy")?.textContent.includes("host") && !(' +
      friend +
      ")",
  );
  await idle();
  assert.equal(await e('!!ctrl("room-allow-cursors")'), false);
  await press("share-my-cursor");
  await e("policy(true)");
  await until(friend);
  await idle();
  assert.deepEqual(await e("changes"), [false, true]);
  // Keep the open panel anchored as the window switches to compact mode.
  await size(760, 640);
  await delay(200);
  await until('!!ctrl("show-room-cursors")?.offsetWidth');
  await shot("member");
  assert.ok(
    await e(
      'Array.from(document.querySelectorAll("#cursor-options input")).every(el=>{const b=el.getBoundingClientRect();return b.x>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight && document.elementFromPoint(b.x+4,b.y+4)===el})',
    ),
  );
  await press("room-pointers");
  await press("back-decks");
  await until('!ctrl("room-pointers")');
  await idle();
} finally {
  await dispose();
}
