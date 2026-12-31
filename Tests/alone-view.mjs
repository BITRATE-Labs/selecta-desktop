// A room with nobody else in it works like no room. Run `npm run build` first.
// Usage: node Tests/alone-view.mjs [png folder]
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { updates } from "./fake-updates.mjs";

const { e, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("alone");
const { click, key } = controls(edge.page);
const by = (id) => `document.querySelector('[data-id="${id}"]')`;
const change = async (code) => {
  await e(`void (${code}, snap.token++)`);
  await delay(300);
};
const owners = "document.querySelectorAll('.ownership').length";
try {
  await install(
    mock +
      updates +
      `
    joinRoom();
    window.g=snap.room.group;
    window.friend=g.people.pop();
    snap.view.board.decks.forEach(d=>{d.owner="dj-1";d.playing=false});
    window.orders=[];
    {
      const invoke=__TAURI_INTERNALS__.invoke;
      __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
        const req=a?.req;
        if(req?.cmd==="offline"||req?.cmd==="cue_listen")orders.push(req);
        if(req?.cmd==="offline"){
          snap.room={...snap.room,role:"solo",online:false,group:undefined};
          snap.token++;
          return null;
        }
        if(req?.cmd==="updates"&&req.action==="restart"){
          orders.push(req);
          // The room's clock takes a moment to go.
          if(orders.filter(r=>r.action==="restart").length===1)
            throw "This computer is keeping a room in time. Wait for the room to end first.";
        }
        return invoke(cmd,a);
      };
    }
  `,
  );
  await size(1440, 900);
  await navigate("library=20&update=50&ready&later");
  await until("!!" + by("room"));

  // Deck ownership: only what is not this DJ's own.
  assert.equal(await e(owners), 0);
  await shot("decks");
  await change("snap.view.board.decks[1].owner=null");
  assert.equal(await e(owners), 1, "a deck somebody left behind");
  await change("snap.view.board.decks[1].owner='dj-1'");

  // The track editor plays on the only output while nothing sounds.
  await change("snap.audio.separate=false,snap.audio.running=true");
  await click('[data-id="edit0"]');
  const listen = by("editor-preview");
  await until("!!" + listen);
  assert.equal(await e(listen + ".disabled"), false);
  await shot("editor");
  await change("snap.view.board.decks[1].playing=true");
  assert.equal(await e(listen + ".disabled"), true, "a deck plays");
  await change("snap.view.board.decks[1].playing=false");
  await key("Escape");
  await until("!document.querySelector('.editorWorkspace')");

  // One way out, and it asks nothing.
  await click('[data-id="room"]');
  await until("!!" + by("leave-room"));
  assert.equal(await e("!!" + by("close-room")), false);
  await shot("room");
  await change("friend.access='listener',g.people.push(friend)");
  assert.equal(await e("!!" + by("close-room")), true, "a listener is here");
  assert.ok((await e(owners)) > 1);
  await change("g.people.pop()");
  await key("Escape");
  await until("!" + by("leave-room"));

  // Restarting for an update leaves the empty room itself.
  await e("advance(true)");
  await until("!!" + by("title-update"));
  await click('[data-id="title-update"]');
  await until("!!" + by("update-now"));
  assert.equal(await e(by("update-now") + ".disabled"), false);
  await shot("update");
  await click('[data-id="update-now"]');
  await until("window.restarted");
  assert.deepEqual(await e("orders.map(r=>r.action??r.cmd)"), [
    "offline",
    "restart",
    "restart",
  ]);
  assert.equal(await e("orders[0].endShared"), true);
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
