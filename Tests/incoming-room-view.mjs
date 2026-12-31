// A room link that opens the installed app: what starts by itself, what asks
// first, and in which order. Run `npm run build` first.
// Usage: node Tests/incoming-room-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { publicCode } from "../src/room-link.ts";
import { mock } from "./fake-desk.mjs";
import { openDesk, waitForDesk } from "./view-fixture.mjs";

const room = "42".repeat(32);
const code = publicCode(room);
const dj = "ABCD-1234-EFGH-5678-WXYZ";
const scene =
  mock +
  `
{
 const inner=__TAURI_INTERNALS__.invoke;
 const solo=snap.room;
 joinRoom();
 const joined=snap.room;
 joined.group.people[1].name="Other DJ";
 snap.room=ask.has("own")?{...joined,public_id:"7".repeat(64)}:solo;
 if(ask.has("same"))snap.room={...joined,public_id:${JSON.stringify(room)}};
 window.did=[];
 const changed=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
 __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
   const r=a?.req;
   if(r?.cmd==="public_rooms")return ask.has("gone")?[]:[{name:"Night Shift",room:${JSON.stringify(room)},invite:"listen/fixture"}];
   if(["join","offline","cancel_room"].includes(r?.cmd)){
     did.push(r);
     if(r.cmd==="offline")snap.room=solo;
     if(r.cmd==="join")setTimeout(()=>{snap.room={...joined,public_id:${JSON.stringify(room)}};changed()},150);
     changed();
     return null;
   }
   return inner(cmd,a);
 };
}`;

const { install, navigate, e, key, shot, dispose, edge } =
  await openDesk("incoming-room-view");
const until = waitForDesk(edge, { log: true });
const by = (id) => `document.querySelector('[data-id="${id}"]')`;
const dialog = 'document.querySelector("dialog[open]")';
const steps = () => e("did.map(r=>r.cmd)");
let visit = 0;
const open = async (query, link) => {
  await navigate("library=5&visit=" + ++visit + query + "#join=" + link);
  await until("!!window.did && !!" + by("room"));
};
try {
  await install(scene);

  // Nothing would stop: it listens at once.
  await open("&empty", code);
  await until("did.length>0");
  assert.deepEqual(await steps(), ["join"]);
  const [listening] = await e("did");
  assert.equal(listening.invite, "listen/fixture");
  await until("!" + dialog);

  // The same for a link that arrives while the app runs.
  await navigate("library=5&empty&visit=" + ++visit);
  await until("!!window.did && !!" + by("room"));
  await e(`location.hash="join=${code}"`);
  await until("did.length===1 && !" + dialog);

  // Playing decks: one question, and Cancel leaves all as it was.
  await open("&playing", code);
  await until("!!" + by("incoming-join"));
  await until(dialog + '.textContent.includes("Listen to Night Shift?")');
  assert.deepEqual(await steps(), []);
  await shot("playing");
  await e(by("incoming-stay") + ".click()");
  await until("!" + dialog);
  assert.deepEqual(await steps(), []);

  // In a room of one's own: the old room is left only after the press.
  await open("&empty&own", code);
  await until("!!" + by("incoming-join"));
  assert.ok(
    await e(dialog + '.textContent.includes("You will leave this room.")'),
  );
  assert.deepEqual(await steps(), []);
  await shot("own-room");
  await e(by("incoming-join") + ".click()");
  await until("did.length===2 && !" + dialog);
  assert.deepEqual(await steps(), ["offline", "join"]);

  // Already there.
  await open("&empty&same", code);
  await until("!" + dialog);
  assert.deepEqual(await steps(), []);

  // A room that ended stops nothing.
  await open("&empty&own&gone", code);
  await until("!!" + by("incoming-join"));
  await e(by("incoming-join") + ".click()");
  await until(`!!document.querySelector('dialog[open] [role="alert"]')`);
  assert.deepEqual(await steps(), []);
  await shot("ended");

  // A DJ invitation joins as a DJ, never by itself, and only with a name.
  await open("&empty", dj);
  await until("!!" + by("incoming-join"));
  assert.ok(await e(dialog + '.textContent.includes("Join as a DJ?")'));
  assert.equal(await e(by("incoming-join") + ".disabled"), true);
  await e(by("incoming-name") + ".focus()");
  for (const letter of "Ada") await key(letter, "Key" + letter.toUpperCase());
  await until("!" + by("incoming-join") + ".disabled");
  await shot("dj-invite");
  assert.deepEqual(await steps(), []);
  await e(by("incoming-join") + ".click()");
  await until("did.length===1 && !" + dialog);
  const [joining] = await e("did");
  assert.equal(joining.invite, dj);
  assert.equal(joining.name, "Ada");
  assert.deepEqual(edge.logs, []);
  console.log("Incoming room links passed");
} finally {
  await dispose();
}
