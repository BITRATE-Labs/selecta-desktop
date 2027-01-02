// Every way to ping, and that a DJ sees their own at once, also alone.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { e, call, key, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("ping");
const { click } = controls(edge.page);
const pin = 'document.querySelector(".pingPin")';
const id = (name) => `document.querySelector('[data-id="${name}"]')`;
const middle = (selector) =>
  e(
    `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`,
  );
const press = async ([x, y], button = "left", modifiers = 0) => {
  const buttons = { left: 1, right: 2, middle: 4 }[button];
  for (const type of ["mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button,
      modifiers,
      buttons: type === "mousePressed" ? buttons : 0,
      clickCount: 1,
    });
};
// The rings are where the pointer was, once, with this name.
const seen = async ([x, y], name) => {
  await until("rings.length>0");
  await until("!" + pin);
  const [[px, py, label], ...more] = await e("rings.splice(0)");
  assert.ok(Math.hypot(px - x, py - y) < 2, [px, py, x, y].join());
  assert.equal(label, name);
  assert.equal(more.length, 0, "Shown once");
};
try {
  await install(
    mock +
      `
    window.pings=[];
    window.rings=[];
    new MutationObserver(all=>{
      for(const {addedNodes} of all)for(const n of addedNodes)
        if(n.matches?.(".pingPin")){
          const r=n.getBoundingClientRect();
          rings.push([r.x,r.y,n.innerText]);
        }
    }).observe(document,{childList:true,subtree:true});
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      if(a?.req?.cmd!=="annotate")return invoke(cmd,a);
      pings.push(a.req.message);
      return null;
    };
    window.enter=()=>{
      joinRoom();
      Object.assign(snap.room.group.settings,{reactions:true,annotations:true,chat_and_pins:true,deck_reactions:true});
      snap.room.group.annotations=[];
      snap.token++;dispatchEvent(new Event("desk-changed"));
    };
  `,
  );
  await size(1366, 768);
  await navigate("library=40&playing");
  await until('!!document.querySelector(".roomPen")');
  await until(`!!document.querySelector('.song[data-position="3"]')`);
  const play = await middle('[data-midi="a.play"]');
  const fader = await middle('[data-midi="a.fader"]');
  const wave = await middle(".wideWave");
  const row = await middle('[data-pane="0"] .song[data-position="3"] .title');

  // Alone it shows here, and is sent to nobody.
  assert.equal(await e("!!" + id("ping")), false);
  const alone = (await e('localStorage.getItem("selecta-room-name")')) || "You";
  for (const at of [play, row]) {
    await press(at, "left", 1);
    await seen(at, alone);
  }
  await press(fader, "middle");
  await seen(fader, alone);
  assert.deepEqual(await e("[pings,sent]"), [[], []]);
  await press(fader, "right");
  await until('!!document.querySelector(".preferences")');
  await key("Escape");
  await until('!document.querySelector(".preferences")');

  await e("enter()");
  await until("!!" + id("ping"));
  const sent = async (at, name = "Me") => {
    await seen(at, name);
    const all = await e("pings.splice(0)");
    assert.equal(all.length, 1);
    assert.equal(all[0].kind, "ping");
    return all[0].places;
  };
  for (const at of [play, row]) {
    await press(at, "left", 1);
    assert.ok((await sent(at)).length > 1, "It names what is there");
  }
  await press(wave, "middle");
  await sent(wave);

  // The button beside the smiley, then a click.
  await click('[data-id="ping"]');
  await until('!!document.querySelector(".roomPen[data-armed]")');
  assert.equal(await e(id("ping") + ".ariaPressed"), "true");
  await shot("armed");
  await press(play);
  await sent(play);
  assert.equal(await e(id("ping") + ".ariaPressed"), "false");
  await click('[data-id="ping"]');
  await key("Escape");
  await until('!document.querySelector(".roomPen[data-armed]")');

  // The right-click menus, at the spot they were opened.
  const title = await middle(".deck.b .trackInfo h2");
  for (const [name, at, layout] of [
    ["mixer", fader, "Mixer layout…"],
    ["wave", wave, "Waves layout…"],
    ["deck", title, "Deck layout…"],
  ]) {
    await press(at, "right");
    await until("!!" + id("ping-here"));
    assert.equal(await e(id("ping-here") + ".innerText"), "Ping\nAlt + click");
    assert.ok(
      await e(
        `[...document.querySelectorAll("dialog.libraryMenu button")].some(b=>b.textContent.trim()===${JSON.stringify(layout)})`,
      ),
    );
    await shot("menu-" + name);
    await click('[data-id="ping-here"]');
    await sent(at);
  }
  await press(fader, "right");
  await click('[data-id="pane-layout"]');
  await until('!!document.querySelector(".preferences")');
  await key("Escape");
  assert.deepEqual(await e("sent"), [], "No control was pressed");

  for (const [w, h] of [
    [1050, 768],
    [1366, 768],
    [1920, 1080],
  ]) {
    await size(w, h);
    await delay(300);
    const [ping, smile] = await e(
      `["ping","reactions-menu"].map(n=>{const r=document.querySelector('[data-id="'+n+'"]').getBoundingClientRect();return [r.left,r.right,r.width]})`,
    );
    assert.ok(ping[2] > 20 && ping[0] >= smile[1], w + "px");
    const { x, y } = await e(
      `(()=>{const r=${id("ping")}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await until(
      'document.querySelector(".deckHint")?.innerText.includes("Alt + click")',
    );
    await shot("bar-" + w);
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 5,
      y: h - 5,
    });
  }
  // A listener points at nothing.
  await e(
    'snap.room.group.people[0].access="listener";snap.token++;dispatchEvent(new Event("desk-changed"))',
  );
  await until("!" + id("ping"));
  await press(play, "left", 1);
  await delay(200);
  assert.equal(await e("!!" + pin), false);
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
