// The room's live actions stay in reach with settings and history folded.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const suite = viewFixture("rooms", process.argv[2]);
const { server, edge, call, e, shot, size } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "room-timeout" });
try {
  await installDesk(
    call,
    mock +
      `
    joinRoom();
    const g=snap.room.group;
    Object.assign(g,{phase:"In sync",gaps:1,during_play:480,held:480,recovered:2400,
      visits:["created","joined","left"].map((kind,i)=>({
        name:i?"":"DJ 1", listener:i>0, kind,
        at_ms:new Date(2026,0,1,23,59,58+i*10).getTime()
      }))
    });
    Object.assign(g.settings,{open_control:true,reactions:true,auto_approve:true,requests:true});
  `,
    1280,
    800,
  );
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=20`,
  });
  const by = (id) => `document.querySelector('[data-id="${id}"]')`;
  const settings = by("room-settings"),
    history = by("room-history");
  await until("!!" + by("room"));
  await e(by("room") + ".click()");
  await until(`!!${settings}&&!!${history}`);
  await delay(200);
  assert.equal(await e(settings + ".open || " + history + ".open"), false);
  await until(
    `document.querySelector(".connection summary").innerText.includes("Earlier audio gap")`,
  );
  const actionsInView = `(()=>{const b=${by("back-decks")}.getBoundingClientRect();return b.y>=0&&b.bottom<=innerHeight&&document.elementFromPoint(b.x+6,b.y+6)?.closest("button")===${by("back-decks")}})()`;
  assert.ok(await e(actionsInView));
  assert.equal(
    await e("document.querySelectorAll('.emptyDecks .deckToken').length"),
    8,
  );
  await shot("room-folded");
  const toggle = async (menu) => {
    await e(menu + '.querySelector("summary").click()');
    await delay(150);
  };
  await toggle(history);
  assert.deepEqual(
    await e(
      `Array.from(document.querySelectorAll(".visits li"),x=>[x.dataset.event,x.querySelector("time").innerText.slice(-8)])`,
    ),
    [
      ["left", "00:00:18"],
      ["joined", "00:00:08"],
      ["created", "23:59:58"],
    ],
  );
  assert.ok(await e(`${history}.innerText.includes("A listener left")`));
  await shot("room-history");
  await toggle(history);
  await toggle(settings);
  assert.ok(await e(by("open-control") + ".offsetWidth>0"));
  await e(settings + '.scrollIntoView({block:"center"})');
  await shot("room-settings");
  await toggle(settings);
  await toggle('document.querySelector(".connection")');
  assert.ok(
    await e(
      'document.querySelector(".connection").innerText.includes("50 ms skipped on this output to catch up")',
    ),
  );
  await e("snap.room.group.waiting_for_timing=true;snap.token++");
  await until(
    'document.querySelector(".connection summary").innerText.includes("Waiting for room timing")',
  );
  await toggle(history);
  await size(1024, 640);
  await delay(200);
  assert.ok(
    await e(
      'Array.from(document.querySelectorAll("dialog[open], .roomSection")).every(x=>x.scrollWidth<=x.clientWidth+1)',
    ),
  );
  assert.ok(await e(actionsInView));
  await shot("room-tight");
  assert.deepEqual(edge.logs, []);
  console.log(
    "Room sections, timestamps across midnight and active vs past timing gaps passed.",
  );
} finally {
  await suite.removeWithRetries(edge, server);
}
