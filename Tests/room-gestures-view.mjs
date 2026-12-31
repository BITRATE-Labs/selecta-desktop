// Right-click a stroke to remove it, without losing the menus under it.
// Alt and a click pings, Alt and a longer press writes a message.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { e, call, key, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("room-gestures");
try {
  await install(
    mock +
      `
    joinRoom();
    const g=window.g=snap.room.group;
    window.el=id=>document.querySelector('[data-id="'+id+'"]');
    window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
    Object.assign(g.settings,{reactions:true,annotations:true,chat_and_pins:true,deck_reactions:true,dj_colors:true});
    g.annotations=[];
    g.pings=[];
    let pinged=0;
    window.asked=[];
    window.line=(id,role,points,at,pinned)=>g.annotations.push({id,role,message:{
      kind:"drawing",places:[[0,...at]],points,...(pinned&&{pinned})}});
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      if(a?.req?.cmd!=="annotate")return invoke(cmd,a);
      const m=a.req.message;
      asked.push(m);
      if(m.kind==="ping"){
        g.pings.push({id:++pinged,role:"dj-1",places:m.places});
        setTimeout(()=>{g.pings.shift();refresh()},2000);
      }
      const mark=g.annotations.find(d=>d.id===m.id);
      if(m.kind==="set_pin")mark.message={...mark.message,pinned:m.pinned};
      if(m.kind==="dismiss")g.annotations=g.annotations.filter(d=>d!==mark||d.message.pinned);
      if(m.kind==="clear_drawings")g.annotations=g.annotations.filter(d=>d.role!=="dj-1"||d.message.pinned);
      refresh();
      return null;
    };
  `,
  );
  await size(1500, 900);
  await navigate("library=40&playing");
  await until('!!document.querySelector(".roomPen")&&!!el("reactions-menu")');
  const mouse = (type, x, y, more) =>
    call("Input.dispatchMouseEvent", { type, x, y, clickCount: 1, ...more });
  const rightClick = async (x, y) => {
    await mouse("mousePressed", x, y, { button: "right", buttons: 2 });
    await mouse("mouseReleased", x, y, { button: "right" });
    await delay(60);
  };
  const closeMenu = async () => {
    await key("Escape");
    await until('!document.querySelector("dialog[open]")');
  };

  // A corner at the middle of the window, 300 px along each side.
  const corner = [
    [-1000, 0],
    [1000, 0],
    [1000, 1500],
  ];
  await e(
    `line(1,"dj-1",${JSON.stringify(corner)},[500,500]);line(2,"dj-1",[[-500,-400],[500,-400]],[300,300]);refresh()`,
  );
  await until('document.querySelectorAll(".sharedInk").length===2');
  // Inside its box and far from its line.
  await rightClick(700, 510);
  assert.equal(await e('!!el("remove-drawing")'), false);
  await until('!!document.querySelector(".preferences")');
  await key("Escape");
  await until('!document.querySelector(".preferences")');
  await rightClick(700, 461);
  await until('!!el("remove-drawing")');
  assert.ok(await e('!!el("clear-my-drawings")'));
  await shot("remove-drawing");
  await e('el("remove-drawing").click()');
  await until('document.querySelectorAll(".sharedInk").length===1');
  assert.deepEqual(await e("asked"), [{ kind: "dismiss", id: 1 }]);

  // Over a track: on the line the drawing comes first, beside it the track.
  const [x, y] = await e(
    `(()=>{const r=document.querySelector('[data-pane="0"] .song[data-position="3"] .title').getBoundingClientRect();return [r.left+40,r.top+r.height/2]})()`,
  );
  await e(
    `asked.length=0;g.annotations=[];line(3,"dj-1",[[-300,0],[300,0]],[${(x / 1500) * 1000},${(y / 900) * 1000}].map(Math.round),true);refresh()`,
  );
  await until('document.querySelectorAll(".sharedInk").length===1');
  await rightClick(x, y);
  await until('!!el("remove-drawing")');
  assert.equal(await e('!!el("clear-my-drawings")'), false);
  await closeMenu();
  await rightClick(x, y + 8);
  await until('!!document.querySelector("dialog[open]")');
  assert.equal(await e('!!el("remove-drawing")'), false);
  await closeMenu();
  // A pinned stroke is unpinned first. The room does not dismiss a pin.
  await rightClick(x, y);
  await until('!!el("remove-drawing")');
  await e('el("remove-drawing").click()');
  await until('!document.querySelector(".sharedInk")');
  assert.deepEqual(await e("asked"), [
    { kind: "set_pin", id: 3, pinned: false },
    { kind: "dismiss", id: 3 },
  ]);

  // Another DJ's pin stays for a guest and goes for a moderator.
  const pinned = `g.annotations=[];line(4,"dj-2",[[-300,0],[300,0]],[500,500],true)`;
  await e(`g.people[0].access="member";${pinned};refresh()`);
  await until('!!document.querySelector(".sharedInk")');
  await rightClick(750, 450);
  assert.equal(await e('!!el("remove-drawing")'), false);
  await key("Escape");
  await e('g.people[0].access="moderator";refresh()');
  await delay(100);
  await rightClick(750, 450);
  await until('!!el("remove-drawing")');
  await closeMenu();

  // A left click goes through to the control under a stroke.
  const [px, py] = await e(
    `(()=>{const r=document.querySelector('[data-midi="a.play"]').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`,
  );
  await e(
    `g.annotations=[];line(5,"dj-1",[[-300,0],[300,0]],[${(px / 1500) * 1000},${(py / 900) * 1000}].map(Math.round));refresh()`,
  );
  await until('!!document.querySelector(".sharedInk")');
  const sent = await e("sent.length");
  await mouse("mousePressed", px, py, { button: "left", buttons: 1 });
  await mouse("mouseReleased", px, py, { button: "left" });
  await until("sent.length>" + sent);

  await e("asked.length=0;g.annotations=[];refresh()");
  const alt = async (at, held, to = at) => {
    await mouse("mousePressed", ...at, {
      button: "left",
      buttons: 1,
      modifiers: 1,
    });
    await delay(held);
    if (to !== at)
      await mouse("mouseMoved", ...to, { button: "left", buttons: 1 });
    await mouse("mouseReleased", ...to, { button: "left", modifiers: 1 });
  };
  const count = await e("sent.length");
  await alt([px, py], 0);
  await until('document.querySelectorAll(".pingPin").length===1');
  const spot = await e(
    '(()=>{const r=document.querySelector(".pingPin").getBoundingClientRect();return [r.x,r.y]})()',
  );
  assert.ok(Math.hypot(spot[0] - px, spot[1] - py) < 1.5, "" + spot);
  assert.ok((await e("asked.at(-1).places.length")) > 1, "It names a control");
  assert.equal(
    await e('document.querySelector(".pingPin bdi").innerText'),
    "Me",
  );
  // A track row, which Alt and a drag would load, and the right edge.
  await alt([x, y], 40);
  await e('g.pings.push({id:99,role:"dj-2",places:[[0,990,400]]});refresh()');
  await until('document.querySelectorAll(".pingPin").length===3');
  await delay(250);
  await shot("pings");
  assert.ok(
    await e(
      '[...document.querySelectorAll(".pingPin bdi")].every(b=>b.getBoundingClientRect().right<=innerWidth)',
    ),
  );
  assert.equal(await e('!!el("annotation-text")'), false);
  assert.equal(await e('asked.every(m=>m.kind==="ping")&&asked.length'), 2);
  await e("g.pings=g.pings.filter(p=>p.id!==99)");
  await until('!document.querySelector(".pingPin")');
  // Holding still opens the message at the same place, on both.
  for (const at of [
    [px, py],
    [x, y],
  ]) {
    await mouse("mousePressed", ...at, {
      button: "left",
      buttons: 1,
      modifiers: 1,
    });
    await delay(200);
    assert.ok(await e('!!document.querySelector(".roomPen[data-holding]")'));
    await shot("hold");
    await until('!!el("annotation-text")');
    await mouse("mouseReleased", ...at, { button: "left", modifiers: 1 });
    await delay(100);
    const pin = await e(
      '(()=>{const r=document.querySelector(".writingPin").getBoundingClientRect();return [r.x,r.y]})()',
    );
    assert.ok(Math.hypot(pin[0] - at[0], pin[1] - at[1]) < 1.5, "" + pin);
    await key("Escape");
    await until('!el("annotation-text")');
  }
  assert.equal(await e("asked.length"), 2);
  // A drag still draws, however long the press was going on.
  await alt([px, py], 100, [px + 60, py + 30]);
  await until("asked.length===3");
  assert.equal(await e("asked.at(-1).kind"), "drawing");
  await e('el("reactions-menu").click()');
  await until('!!el("ping")?.offsetWidth');
  await shot("menu");
  await e('el("ping").click()');
  await until('!!document.querySelector(".roomPen[data-armed]")');
  await mouse("mousePressed", 700, 300, { button: "left", buttons: 1 });
  await mouse("mouseReleased", 700, 300, { button: "left" });
  await until('asked.length===4&&!document.querySelector("[data-armed]")');
  assert.equal(await e("asked.at(-1).kind"), "ping");
  assert.equal(await e("sent.length"), count, "The decks stay untouched");
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await alt([px, py], 0);
  await until('!!document.querySelector(".pingPin")');
  assert.equal(
    await e(
      'getComputedStyle(document.querySelector(".pingPin circle")).animationName',
    ),
    "none",
  );
  await shot("ping-still");
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
