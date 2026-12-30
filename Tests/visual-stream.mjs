import { controls } from "../web/cdp.mjs";
import { publicCode } from "../src/room-link.ts";

// Only synthetic directory identifiers enter this rehearsal. The Stage layout
// and every private save must stay free of room identity and listener codes.
export async function checkStream({ suite, desk, open, asked, says, token }) {
  const { edge, e, expect, same, ok, shot } = suite;
  const { click } = controls(edge.page);
  const room = "a".repeat(64);
  const code = publicCode(room);
  const start = asked.length;
  const requests = (action) =>
    asked.slice(start).filter((v) => v.action === action);
  desk.shows = {};
  desk.logo = { src: null, mark: true, on: false, size: 1 };
  desk.library = {};
  desk.media = [];
  await e('localStorage.setItem("selecta-monitor-venue","simple")');
  await open(1440, 900);
  const tile = '[data-id="stream-tile"]';
  const editor = '[data-agent="visuals.layout"]';
  const selector = '.vlWork [data-id="stream-listener"]';
  const checkbox = `document.querySelector('${selector}')`;
  const ready = 'document.querySelector(".vlWork .vjTake")?.disabled===false';
  await click(tile);
  await expect('!!document.querySelector(".vjSwitch .vjTake")');
  same(requests("take").length, 0);
  await click(editor);
  await expect(checkbox + "?.disabled");
  // The same room can go from unlisted to listed and back.
  await e(`joinRoom(); snap.room.public_id="a".repeat(64);
    snap.room.group.settings.listed="Listener code active"; snap.token++`);
  await expect(ready);
  same(await e(checkbox + ".disabled"), true);
  await e(
    `Object.assign(snap.room.group.settings,{listing:"Public",listed:"Listed"});snap.token++`,
  );
  await expect(checkbox + "?.disabled===false");
  same(await e(checkbox + ".checked"), false);
  await click(selector);
  await expect('!!document.querySelector(".vlScene .streamPreview")');
  await shot("stream-preview");
  same(requests("listener_link").length, 0);
  same(requests("take").length, 0);
  await expect(ready);
  const grant = await says("listener_link", async () => {
    await e('document.querySelector(".vlWork .vjTake").focus()');
    const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
    await edge.page.call("Input.dispatchKeyEvent", {
      type: "keyDown",
      text: "\r",
      ...enter,
    });
    await edge.page.call("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
  });
  same([grant.room, grant.code], [room, code]);
  same(requests("take").length, 1);
  same(desk.shows.simple.layout.streamPreset, true);
  const persisted = JSON.stringify([...requests("take"), ...requests("save")]);
  ok(!persisted.includes(room) && !persisted.includes(code));
  // A separate Program renderer outlives the workspace and its own monitors.
  await e(`{
    const viewer = document.createElement("iframe");
    viewer.id="streamViewer";
    viewer.src=location.origin+${JSON.stringify(token)}+"?live=simple";
    viewer.style="position:fixed;bottom:0;opacity:0;pointer-events:none";
    document.body.append(viewer);
  }`);
  await expect(
    '!!document.querySelector("#streamViewer").contentDocument?.querySelector("canvas")',
  );
  await e(`{
    const stage = document.querySelector("#streamViewer").contentWindow;
    const paint = stage.CanvasRenderingContext2D.prototype.fillText;
    // Sample complete Program renders. Each approved code and the corner
    // mark must coexist even as the independent animation clocks tick.
    const bars = stage.CanvasRenderingContext2D.prototype.roundRect;
    const screen = stage.document.querySelector("canvas");
    window.linkPaints=0;
    window.framePairs=[];
    let bits = 0, queued = false;
    const seen = bit => {
      bits |= bit;
      if (queued) return;
      queued = true;
      queueMicrotask(()=>{
        if(window.framePairs.length<18) window.framePairs.push(bits);
        bits=0;
        queued=false;
      });
    };
    stage.CanvasRenderingContext2D.prototype.roundRect=function(x,y,w,...args){
      if(this.canvas===screen && x===4 && w===4 && this.getTransform().e>screen.width*.75)
        seen(2);
      return bars.call(this,x,y,w,...args);
    };
    stage.CanvasRenderingContext2D.prototype.fillText=function(text,...args){
      if(this.canvas===screen && text===${JSON.stringify(code)}){ window.linkPaints++;seen(1); }
      return paint.call(this,text,...args);
    };
  }`);
  await expect("framePairs.length===18");
  same(await e("framePairs"), Array(18).fill(3));
  await expect("linkPaints > 1");
  await click('[data-agent="visuals.close"]');
  await expect('!!document.querySelector(".vjDesk.vjHidden")');
  await e("window.linkPaints=0");
  await expect("linkPaints > 2");
  same(requests("listener_link").length, 1);
  await click('[data-agent="visuals.open"]');
  await expect('!!document.querySelector(".vjDesk:not(.vjHidden)")');
  await click(editor);
  await expect(checkbox + ".checked===true");
  await click('.vlWork [data-id="stream-join"]');
  await expect(ready);
  same(requests("listener_link").length, 1);
  const openDex = await says("listener_link", () => click(".vlWork .vjTake"));
  same([openDex.code, openDex.join], [code, true]);
  await expect(checkbox + ".disabled===false");
  // Revoke on room switch even when both rooms are publicly listed.
  const change = await says("listener_link", () =>
    e('snap.room.public_id="b".repeat(64);snap.token++'),
  );
  same(change.room, "");
  await e('document.querySelector("#streamViewer").remove()');
  await expect(checkbox + ".checked===false");
  await click(selector);
  await expect(ready);
  await says("listener_link", () => click(".vlWork .vjTake"));
  await expect(checkbox + ".disabled===false");
  await click(selector);
  await expect(ready);
  const off = await says("listener_link", () => click(".vlWork .vjTake"));
  same(off.room, "");
  await expect(checkbox + ".disabled===false");
  await click(selector);
  await expect(ready);
  await says("listener_link", () => click(".vlWork .vjTake"));
  const hide = await says("listener_link", () =>
    e(`snap.room.group.settings.listing=null;
    snap.room.group.settings.listed="Listener code active";snap.token++`),
  );
  same(hide.room, "");
  await expect(checkbox + ".disabled");
  same(await e(checkbox + ".checked"), false);
  same(await e('!!document.querySelector(".vlScene .streamPreview")'), false);
  same(requests("take").length, 5);
}
