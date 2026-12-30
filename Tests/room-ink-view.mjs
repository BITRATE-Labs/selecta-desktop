// Hold Alt through multiple strokes while the room echoes the board late.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { e, call, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("room-ink");
try {
  await install(
    mock +
      `
    joinRoom();
    const g=window.g=snap.room.group;
    Object.assign(g.settings,{reactions:true,annotations:true,chat_and_pins:true,deck_reactions:true,dj_colors:true,cursors:true});
    g.annotations=[];
    const echo=window.echo=[];
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      if(a?.req?.cmd!=="annotate")return invoke(cmd,a);
      const mark={id:echo.length+1,role:snap.room.role,message:a.req.message};
      echo.push(mark);
      if(!window.dropEcho)setTimeout(()=>{
        g.annotations.push(mark);
        snap.token++;
        dispatchEvent(new Event("desk-changed"));
      },320);
      return null;
    };
    window.countPaths=()=>Array.from(document.querySelectorAll(".sharedInk")).filter(el=>el.getBoundingClientRect().width>0).length;
    window.missingInk=[];
    const check=()=>{
      const count=countPaths();
      if(count<echo.length)missingInk.push([echo.length,count]);
      if(!window.endCheck)requestAnimationFrame(check)
    };
    requestAnimationFrame(check);
  `,
  );
  await size(1550, 900);
  await navigate("library=40&playing");
  await until('!!document.querySelector(".roomPen")');
  const [x, y] = await e(
    `(()=>{const r=document.querySelector('[data-midi="a.play"]').getBoundingClientRect();return [r.left+10,r.top+10]})()`,
  );
  const mouse = (type, dx, dy, clickCount = 1) =>
    call("Input.dispatchMouseEvent", {
      type,
      x: x + dx,
      y: y + dy,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      modifiers: clickCount === 2 ? 0 : 1,
      clickCount,
    });
  const alt = (down) =>
    call("Input.dispatchKeyEvent", {
      type: down ? "rawKeyDown" : "keyUp",
      key: "Alt",
      code: "AltLeft",
      windowsVirtualKeyCode: 18,
      modifiers: down ? 1 : 0,
    });
  const drag = async (i) => {
    await mouse("mousePressed", 0, i * 4, i + 1);
    for (let n = 1; n <= 5; n++)
      await mouse("mouseMoved", n * 8, i * 4 + n * 2);
    await mouse("mouseReleased", 40, i * 4 + 10, i + 1);
  };
  const start = await e("sent.length");
  await alt(true);
  for (let i = 0; i < 3; i++) await drag(i);
  await alt(false);
  await delay(500);
  await until(
    "echo.length===3 && g.annotations.length===3 && countPaths()===3",
  );
  await shot("three-strokes");
  assert.equal(
    await e("sent.length"),
    start,
    "A gesture leaked through to Play",
  );
  const gaps = await e("window.endCheck=true;missingInk.length");
  console.log("3 strokes, missing frames during echo:", gaps);
  assert.equal(gaps, 0);
  assert.equal(
    await e('document.querySelectorAll(".roomMessages .sharedInk").length'),
    3,
  );
  await e("window.dropEcho=true");
  await alt(true);
  await drag(0);
  await alt(false);
  await until("countPaths()===4");
  await until("countPaths()===3");
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
