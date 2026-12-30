// The room's live actions stay in reach with settings and history folded.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";
import {
  buttonInsets,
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
    if(ask.has("solo")) {
      const invoke=__TAURI_INTERNALS__.invoke;
      __TAURI_INTERNALS__.invoke=(cmd,args)=>args?.req?.cmd==="public_rooms"
        ? Promise.resolve([{room:"fixture",name:"Open room",dj:"DJ".repeat(16),listeners:3}])
        : invoke(cmd,args);
    } else {
      joinRoom();
      snap.room.public_id="2".repeat(64);
      Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>window.copied=value}});
      const g=snap.room.group;
      Object.assign(g,{phase:"In sync",gaps:1,during_play:480,held:480,recovered:2400,
        visits:["created","joined","left"].map((kind,i)=>({
          name:i?"":"DJ 1", listener:i>0, kind,
          at_ms:new Date(2026,0,1,23,59,58+i*10).getTime()
        }))
      });
      Object.assign(g.settings,{open_control:true,reactions:true,auto_approve:true,requests:true});
      window.listings=[];
      const invoke=__TAURI_INTERNALS__.invoke;
      __TAURI_INTERNALS__.invoke=(cmd,args)=>{
        if(args?.req?.cmd==="manage"&&args.req.change.action==="listing"){
          const name=args.req.change.name;
          listings.push(name);g.settings.listing=name;g.settings.listed=name?"Listed":"Listener code off";
          snap.token++;
          return Promise.resolve(null);
        }
        return invoke(cmd,args);
      };
    }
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
  assert.equal(
    await e('!!document.querySelector("header .roomLeader")'),
    false,
  );
  assert.equal(
    await e(by("room") + '.getAttribute("data-hint")'),
    "Hosted by Selecta",
  );
  await e(by("room") + ".click()");
  await until(`!!${settings}&&!!${history}`);
  await delay(200);
  const checkCorner = async () => {
    const layout = await e(`(()=>{
      const cursors=${by("room-pointers")}, dialog=cursors.closest("dialog");
      const close=dialog.querySelector(".modalDismiss");
      const d=dialog.getBoundingClientRect(), c=close.getBoundingClientRect();
      const p=cursors.getBoundingClientRect();
      const hit=(b,r)=>document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b;
      return {
        flush:Math.abs(c.top-d.top-dialog.clientTop)<1 && Math.abs(d.right-dialog.clientLeft-c.right)<1,
        separated:c.left-p.right>=8,
        reachable:hit(close,c)&&hit(cursors,p)
      };
    })()`);
    assert.deepEqual(layout, { flush: true, separated: true, reachable: true });
  };
  await checkCorner();
  assert.equal(await e(settings + ".open || " + history + ".open"), false);
  await until(
    `document.querySelector(".connection summary").innerText.includes("Earlier audio gap")`,
  );
  const actionsInView = `(()=>{const b=${by("back-decks")}.getBoundingClientRect();return b.y>=0&&b.bottom<=innerHeight&&document.elementFromPoint(b.x+6,b.y+6)?.closest("button")===${by("back-decks")}})()`;
  assert.ok(await e(actionsInView));
  const picker = by("link-view"),
    copy = by("copy-link");
  const checkPadding = async (selector) => {
    const insets = await e(buttonInsets(selector));
    assert.ok(Math.min(...insets) >= 10, selector + " insets " + insets);
  };
  await checkPadding('[data-id="copy-link"]');
  assert.equal(await e(`${picker}.value`), "watch");
  const { click, key } = controls(edge.page);
  if (await e('CSS.supports("appearance: base-select")')) {
    await click('[data-id="link-view"]');
    await until(`${picker}.matches(":open")`);
    assert.equal(
      await e(`getComputedStyle(${picker}).appearance`),
      "base-select",
    );
    await shot("room-picker");
    await key("ArrowDown");
    await key("Enter");
  } else {
    await e(
      `${picker}.value="compact";${picker}.dispatchEvent(new Event("change",{bubbles:true}))`,
    );
  }
  await until(`${picker}.value==="compact"`);
  await click('[data-id="copy-link"]');
  await until(`${copy}.innerText==="Copied"`);
  assert.ok(
    await e(
      'new URL(window.copied).pathname==="/d/"+document.querySelector(".roomCode").innerText',
    ),
  );
  await checkPadding('[data-id="copy-link"]');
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
  const visibility = by("list-publicly");
  const action = by("confirm-visibility");
  await until(visibility + '.textContent==="Make public"');
  for (const label of ["Make public", "Make private"]) {
    await e(visibility + ".click()");
    await until(action + "?.textContent===" + JSON.stringify(label));
    const n = await e("listings.length");
    await click('[data-id="cancel-visibility"]');
    await until("!" + action);
    assert.equal(await e("listings.length"), n, "No changes on cancel");
    await e(visibility + ".click()");
    await until("!!" + action);
    if (!n) await shot("publish-room");
    await click('[data-id="confirm-visibility"]');
    await until(
      "!" +
        action +
        " && listings.length===" +
        (n + 1) +
        " && " +
        visibility +
        ".textContent!==" +
        JSON.stringify(label),
    );
  }
  assert.deepEqual(await e("listings"), ["Me", null]);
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
  await checkPadding('[data-id="copy-link"]');
  assert.ok(
    await e(
      'Array.from(document.querySelectorAll("dialog[open], .popScroll, .roomSection")).every(x=>x.scrollWidth<=x.clientWidth+1)',
    ),
  );
  assert.ok(await e(actionsInView));
  await shot("room-tight");
  await size(760, 400);
  await e(history + '.scrollIntoView({block:"center"})');
  await checkCorner();
  assert.ok(await e(actionsInView));
  await click("dialog[open] .modalDismiss");
  await until('!document.querySelector("dialog[open]")');
  await size(1366, 768);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?solo`,
  });
  await until("!!" + by("room"));
  await click('[data-id="room"]');
  await until('!!document.querySelector(".publicRooms button")');
  assert.ok(
    await e(
      `document.querySelector(".roomActions").getBoundingClientRect().right<=document.querySelector(".roomDiscovery").getBoundingClientRect().left && !!${by("enter-invite")} && !!${by("enter-room")}`,
    ),
    "Discovery, joining and hosting are available before naming a DJ",
  );
  const publicChoice = by("start-listed");
  const privateChoice = by("start-private");
  await until(privateChoice + '.getAttribute("aria-pressed")==="true"');
  await shot("room-discovery");
  await e(publicChoice + ".click()");
  await until(publicChoice + '.getAttribute("aria-pressed")==="true"');
  await delay(230);
  await shot("room-public");
  const pressed = (id) => by(id) + '.getAttribute("aria-pressed")==="true"';
  await e(by("join-decks-4") + ".click()");
  await until(pressed("join-decks-4"));
  await e(by("start-splitDecks") + ".click()");
  await until(pressed("start-max-4"));
  await e(by("start-max-2") + ".click()");
  await until(pressed("start-default-2"));
  assert.ok(await e(by("start-default-4") + ".disabled"));
  await e(by("start-max-4") + ".click()");
  await until(pressed("start-max-4"));
  assert.ok(await e(pressed("start-default-2")));
  await shot("room-allocation");
  const startup = 'dialog[open][aria-label="Startup room"]';
  const openStartup = async () => {
    await e(by("edit-startup-room") + ".click()");
    await until(`!!document.querySelector('${startup} .startupEditor')`);
    assert.ok(
      await e(`(()=>{
      const panel=document.querySelector('${startup}');
      const body=panel.querySelector('.popScroll');
      const action=panel.querySelector('.settingsActions');
      const box=panel.getBoundingClientRect();
      return !panel.closest('.roomButtons') && box.top>=0 && box.bottom<=innerHeight+1 &&
        body.scrollWidth<=body.clientWidth+1 && action.offsetTop>panel.querySelector('.roomVisibility').offsetTop;
    })()`),
    );
  };
  await openStartup();
  assert.equal(
    await e(by("startup-listed") + '.getAttribute("aria-pressed")'),
    "true",
  );
  assert.ok(await e(pressed("startup-default-2")));
  await e(by("startup-default-4") + ".click()");
  await until(pressed("startup-default-4"));
  await e(by("startup-private") + ".click()");
  await delay(230);
  await shot("room-startup");
  await e(
    `document.querySelector('${startup} .settingsActions .bare').click()`,
  );
  await until(`!document.querySelector('${startup}')`);
  assert.equal(
    await e(publicChoice + '.getAttribute("aria-pressed")'),
    "true",
    "cancel changed current room",
  );
  assert.ok(await e(pressed("start-default-2")));

  await e(privateChoice + ".click()");
  await until(privateChoice + '.getAttribute("aria-pressed")==="true"');
  assert.equal(await e('calls.includes("manage")'), false);
  await size(760, 400);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?solo&name=DJ&text=225`,
  });
  await until(
    `!!${by("room")} && document.documentElement.dataset.textPercent==="225"`,
  );
  await click('[data-id="room"]');
  await until('!!document.querySelector(".publicRooms button")');
  await checkPadding('[data-id="enter-room"]');

  await until("!!" + by("enter-invite"));
  for (const selector of [
    '[data-id="join-room"]',
    '[data-id="enter-room"]',
    ".publicRooms button",
  ]) {
    await checkPadding(selector);
  }
  assert.ok(
    await e(`(() => {
      const form=document.querySelector(".roomStart");
      const right=form.getBoundingClientRect().left + form.clientLeft + form.clientWidth;
      const actions=form.querySelectorAll(".roomButtons button, .publicRooms button");
      return form.scrollWidth <= form.clientWidth + 1 &&
        Array.from(actions).every(b=>right-b.getBoundingClientRect().right>=7.5);
    })()`),
    "Join actions fit with room beside the scrollbar",
  );
  await e(by("enter-room") + '.scrollIntoView({block:"center"})');
  await shot("room-join-large");
  await openStartup();
  await e(by("save-startup-room") + '.scrollIntoView({block:"nearest"})');
  await checkPadding('[data-id="save-startup-room"]');
  await shot("room-startup-large");
  await e(by("save-startup-room") + ".click()");
  await until(`!document.querySelector('${startup}')`);
  assert.ok(
    await e(`!!document.querySelector('dialog[open] form.roomStart')`),
    "saving a startup preset must not start a room",
  );
  assert.deepEqual(edge.logs, []);
  console.log(
    "Room sections, timestamps across midnight and active vs past timing gaps passed.",
  );
} finally {
  await suite.removeWithRetries(edge, server);
}
