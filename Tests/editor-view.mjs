// Sliding, zooming and clicking markers in the track editor, with real
// pointer events in headless Edge.
// Run `npx vite build` first. Usage: node Tests/editor-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  viewFixture,
  installDesk,
  viewport,
  waitForPaint,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("editor", process.argv[2]);
const server = await suite.serve();
const HZ = 48000;
// Between two beats of the 174 BPM grid, so a snapped click would miss them.
const cues = [
  { key: "a", at: HZ * 36, slot: 0, end: null, name: "One" },
  { key: "b", at: HZ * 44, slot: null, end: null, name: "Two" },
  { key: "c", at: HZ * 200, slot: 1, end: HZ * 204, name: "Loop" },
].map((c) => ({ ...c, at: c.at + 3000 }));
const source =
  mock +
  `{const real=__TAURI_INTERNALS__.invoke;__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  if(cmd==="waveform")return new Uint8Array(6000).fill(90).buffer;
  const r=await real(cmd,a);
  if(cmd==="request"&&a.req.cmd==="library")r.catalog.local[id(0)]={cues:${JSON.stringify(cues)},hidden:[],styles:{}};
  return r;}}`;
let edge;
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  const until = waitForPaint(e, 100, 200);
  await installDesk(call, source);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=1`,
  });
  await until(`!!document.querySelector('[data-id="edit0"]:enabled')`);
  await e(`document.querySelector('[data-id="edit0"]').click()`);
  await until(`document.querySelectorAll(".editorDetail .editorPin").length>1`);

  const at = () =>
    e(
      `+document.querySelector('[data-id="editor-wave"]').getAttribute("aria-valuenow")`,
    );
  const box = (q) =>
    e(
      `(()=>{const r=document.querySelector(${JSON.stringify(q)}).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`,
    );
  const beats = () =>
    e(`+document.querySelector(".editorRail .zoomCount").textContent`);
  const detail = '[data-id="editor-wave"]',
    overview = '[data-id="editor-overview"]',
    view = '[data-id="view-box"]';
  const pin = (n, where) =>
    `${where} [data-pin="${n < 3 ? cues[n].at : HZ * 66}"]`;
  let type = "mouse";
  const send = (kind, x, y, down) =>
    type === "touch"
      ? call("Input.dispatchTouchEvent", {
          type: { move: "touchMove", down: "touchStart", up: "touchEnd" }[kind],
          touchPoints: kind === "up" ? [] : [{ x, y }],
        })
      : call("Input.dispatchMouseEvent", {
          type: {
            move: "mouseMoved",
            down: "mousePressed",
            up: "mouseReleased",
          }[kind],
          x,
          y,
          button: kind === "move" && !down ? "none" : "left",
          buttons: kind === "up" || !down ? 0 : 1,
          clickCount: kind === "move" ? 0 : 1,
          pointerType: type,
        });
  // Press, go through the given steps and release.
  const drag = async (x, y, ...steps) => {
    if (type !== "touch") await send("move", x, y);
    await send("down", x, y, true);
    for (const [dx, dy = 0] of steps) {
      x += dx;
      y += dy;
      await send("move", x, y, true);
      await delay(40);
    }
    await send("up", x, y);
    await delay(150);
  };
  const cursorAt = async (x, y) => {
    await send("move", x, y);
    await delay(60);
    return e(`getComputedStyle(document.elementFromPoint(${x},${y})).cursor`);
  };
  const button = async (label) => {
    const b = await box(label);
    await drag(b.x + b.w / 2, b.y + b.h / 2);
  };
  const middle = async () => {
    const b = await box(view);
    return [b.x + b.w / 2, b.y + b.h / 2];
  };
  const cueX = async () => (await box(pin(0, detail))).x;

  // The deck stands at 0:40. Zooming with buttons and wheel keeps the time.
  const deck = HZ * 40;
  assert.equal(await at(), deck);
  await shot("editor-open");

  // One click on a line, and on a chevron, selects exactly that marker.
  let d = await box(detail);
  let p = await box(pin(0, detail));
  const clear = d.y + d.h * 0.55;
  assert.equal(await cursorAt(p.x, clear), "pointer");
  assert.equal(await cursorAt(p.x + 60, clear), "crosshair");
  await drag(p.x + 3, clear);
  assert.equal(await at(), cues[0].at, "line");
  p = await box(pin(1, detail));
  await drag(p.x + 6, d.y + 3);
  assert.equal(await at(), cues[1].at, "chevron");
  // A shaky click is still a click.
  p = await box(pin(0, detail));
  await drag(p.x, clear, [2], [-1]);
  assert.equal(await at(), cues[0].at, "shaky click");
  // A click elsewhere moves the time, a longer drag takes it along.
  await drag(p.x + 100, clear);
  const elsewhere = await at();
  assert.ok(elsewhere > cues[0].at && elsewhere < cues[1].at, "elsewhere");
  await drag(p.x + 40, clear, [30], [30]);
  assert.equal(await at(), elsewhere, "drag");
  await drag(p.x, clear);

  // Zoom keeps the time where it is.
  for (const label of ["Zoom in", "Zoom out", "Zoom out"]) {
    await button(`.editorRail [aria-label="${label}"]`);
    assert.equal(await at(), cues[0].at, label);
  }
  assert.equal(await beats(), 64);
  // A marker under the mouse stays put even though a different one is selected.
  const fixed = (await box(pin(1, detail))).x;
  const wheel = async (x, y, deltaY) => {
    await call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY,
    });
    await delay(230);
  };
  for (const delta of [-120, 120]) {
    await wheel(fixed, clear, delta);
    assert.equal(await at(), cues[0].at, "wheel");
    const actual = (await box(pin(1, detail))).x;
    assert.ok(
      Math.abs(actual - fixed) < 2,
      "wheel moved the pointer's time by " + (actual - fixed) + " px",
    );
  }

  // Moving either edge or the whole view never edits the selected time.
  const before = await cueX();
  await drag(...(await middle()), [5], [3]);
  assert.equal(await at(), cues[0].at, "small slide");
  assert.ok((await cueX()) < before, "the view did not slide");
  await drag(...(await middle()), [100], [100], [100]);
  const offscreen = '[data-id="find-selection"]';
  assert.equal(await at(), cues[0].at, "selection stayed on its cue");
  assert.ok(
    await e(
      '!!document.querySelector(".editorOverview .editorNeedle") && !document.querySelector(".editorDetail .editorNeedle")',
    ),
  );
  await shot("editor-away");
  await drag(...(await middle()), [-8]);
  assert.equal(await at(), cues[0].at, "reverse slide");
  await button(offscreen);
  assert.ok(
    Math.abs((await cueX()) - (d.x + d.w / 2)) < 2,
    "returned to the same cue",
  );
  await drag(...(await middle()), [-280]);
  assert.equal(await at(), cues[0].at, "start of track");
  let b = await box(view);
  await drag(b.x + b.w - 5, b.y + b.h / 2, [30], [30]);
  assert.equal(await at(), cues[0].at, "wider");
  b = await box(view);
  await drag(b.x + b.w - 5, b.y + b.h / 2, [-200]);
  assert.equal(await at(), cues[0].at, "narrower");
  await button(offscreen);

  // Markers in the overview, also one under the window.
  let o = await box(overview);
  p = await box(pin(2, overview));
  assert.equal(await cursorAt(p.x + 2, o.y + o.h / 2), "pointer");
  await drag(p.x + 3, o.y + o.h / 2);
  assert.equal(await at(), cues[2].at, "overview line");
  // The hand on a marker lets go when the window under it slides.
  const [x, y] = [p.x + 2, o.y + o.h / 2];
  assert.equal(await cursorAt(x, y), "pointer");
  await send("down", x, y, true);
  await send("move", x + 40, y, true);
  await delay(100);
  assert.match(
    await e(`getComputedStyle(document.querySelector('${view}')).cursor`),
    /^grab/,
  );
  await send("up", x + 40, y);
  await delay(150);
  assert.equal(await at(), cues[2].at, "slid from a marker");
  await drag(o.x + o.w * 0.9, o.y + o.h / 2);
  assert.ok((await at()) > HZ * 265, "overview elsewhere");
  // A click on an end pulls nothing and chooses nothing.
  const kept = await at();
  b = await box(view);
  await drag(b.x + 5, b.y + b.h / 2, [2]);
  assert.equal(await at(), kept, "a click on an end");
  p = await box(pin(3, overview));
  await drag(p.x + 1, o.y + o.h / 2);
  assert.equal(await at(), HZ * 66, "phrase marker");
  const selectedMarker = () =>
    e(
      `document.querySelector('.phraseRow:has([aria-expanded=true])')?.dataset.frame`,
    );
  assert.equal(await selectedMarker(), String(HZ * 66));

  // The waveform stays under the pointer whatever is chosen or shown below it.
  for (const [width, height] of [
    [3840, 2160],
    [900, 700],
  ]) {
    await viewport(call, width, height);
    await delay(300);
    const top = async () => (await box(detail)).y;
    const was = await top();
    const still = async (what) =>
      assert.equal(await top(), was, what + " at " + width);
    d = await box(detail);
    await drag(d.x + d.w * 0.7, d.y + d.h * 0.55);
    assert.notEqual(await at(), HZ * 66, "the line left the marker");
    assert.equal(await selectedMarker(), undefined);
    await still("a new marker");
    await button('[data-id="phrase-markers"]');
    await still("the phrase filter");
    await button('[data-id="editor-grid"]');
    await still("the grid");
    await button('[data-id="grid-later"]');
    await still("a moved grid");
    await button('[data-id="grid-earlier"]');
    await button('[data-id="editor-markers"]');
    await button('[data-id="points0"]');
    await still("all markers");
    await button(`${overview} [data-pin="${HZ * 66}"]`);
    assert.equal(await at(), HZ * 66, "the line returned to the marker");
    await still("the marker again");
  }
  await viewport(call, 1440, 900);
  await delay(300);

  // Choosing a visible time leaves the view alone.
  while ((await beats()) < 32)
    await button('.editorRail [aria-label="Zoom out"]');
  const held = async (run) => {
    const was = await box(view);
    await run();
    assert.deepEqual(await box(view), was);
  };
  await held(async () => {
    d = await box(detail);
    await drag(d.x + d.w * 0.9, clear);
  });
  await held(async () => {
    await e(`document.querySelector('${detail}').focus()`);
    for (const kind of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type: kind,
        key: "ArrowLeft",
        code: "ArrowLeft",
        windowsVirtualKeyCode: 37,
      });
    await delay(150);
  });
  // A new tempo keeps both the time and the view.
  await held(async () => {
    await button('[data-id="editor-grid"]');
    const time = await at();
    const half = (await beats()) / 2;
    await button('[aria-label="Halve BPM"]');
    assert.equal(await at(), time, "half tempo");
    assert.equal(await beats(), half);
    await button('[aria-label="Double BPM"]');
    assert.equal(await at(), time, "double tempo");
    await button('[data-id="editor-markers"]');
  });
  await e(`document.querySelector('[data-id="find-playhead"]').click()`);
  await delay(200);
  assert.equal(await at(), deck, "Find playhead");

  // A time chosen outside the view comes to its middle, a loop as a whole.
  const inView = async (q) => {
    const b = await box(q);
    d = await box(detail);
    return [(b.x - d.x) / d.w, (b.x + b.w - d.x) / d.w];
  };
  const mid = (n, what) => assert.ok(Math.abs(n - 0.5) < 0.01, what + " " + n);
  await e(`document.querySelector('[data-id="points0"]').click()`);
  await until(`!!document.querySelector('[data-id="show-c"]')`);
  await e(`document.querySelector('[data-id="show-c"]').click()`);
  await delay(200);
  assert.equal(await at(), cues[2].at, "loop row");
  const [from, to] = await inView(pin(2, detail));
  mid((from + to) / 2, "loop");
  await shot("editor-loop");
  // A detached loop keeps both ends, even when the start is offscreen.
  await button('.editorRail [aria-label="Zoom in"]');
  assert.equal(await at(), cues[2].at, "zoom on a loop");
  await drag(...(await middle()), [60]);
  assert.equal(await at(), cues[2].at, "slid off a loop");
  await button(offscreen);
  assert.equal(await at(), cues[2].at);
  const loop = await inView(pin(2, detail));
  mid((loop[0] + loop[1]) / 2, "return to loop");
  await e(`document.querySelector('[data-id="show-a"]').click()`);
  await delay(200);
  mid((await inView(".editorDetail .editorNeedle"))[0], "cue row");
  await e(`document.querySelector('[data-id="show-c"]').click()`);
  await e(`document.querySelector('[data-id="find-playhead"]').click()`);
  await delay(200);
  mid((await inView(".editorDetail .editorDeckPosition"))[0], "Find playhead");
  await button('.editorRail [aria-label="Zoom out"]');
  // Zoomed in, a click lands on a beat near it, or else exactly where it is.
  while ((await beats()) > 4)
    await button('.editorRail [aria-label="Zoom in"]');
  const beat = (HZ * 60) / 174;
  const near = [];
  for (let dx = 0; dx < d.w / (await beats()); dx += 16) {
    await drag(d.x + d.w * 0.6 + dx, clear);
    const off = (await at()) % beat;
    near.push(Math.min(off, beat - off) <= 1);
  }
  const snapped = near.filter(Boolean).length;
  assert.ok(snapped >= 2 && snapped <= 4, "near a beat: " + near);
  await e(`document.querySelector('[data-id="find-playhead"]').click()`);
  while ((await beats()) < 32)
    await button('.editorRail [aria-label="Zoom out"]');

  // The same with a finger and a pen.
  for (type of ["touch", "pen"]) {
    if (type === "touch")
      await call("Emulation.setTouchEmulationEnabled", { enabled: true });
    p = await box(pin(1, detail));
    await drag(p.x + 3, clear, [1]);
    assert.equal(await at(), cues[1].at, type);
    const wide = await beats();
    await drag(...(await middle()), [5]);
    assert.equal(await at(), cues[1].at, type + " slide");
    assert.equal(await beats(), wide, type + " slide");
    p = await box(pin(0, overview));
    await drag(p.x, o.y + o.h / 2, [1]);
    assert.equal(await at(), cues[0].at, type + " overview");
    if (type === "touch")
      await call("Emulation.setTouchEmulationEnabled", { enabled: false });
  }
  await shot("editor-end");

  // The times of the deck and of a new marker leave a drop's name readable.
  await e(
    `snap.view.board.decks[0].pos=${HZ * 66};snap.token++;dispatchEvent(new Event("desk-changed"))`,
  );
  await e(`document.querySelector('[data-id="find-playhead"]').click()`);
  await delay(300);
  for (const kind of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      ...{ type: kind, key: "m", code: "KeyM", windowsVirtualKeyCode: 77 },
    });
  await until(`!!document.querySelector(".editorDetail [data-new]")`);
  await shot("editor-drop");
  const name = await box(".editorDetail .sectionPin strong");
  for (const chip of [".editorNeedle b", ".editorDeckPosition b"]) {
    const c = await box(".editorDetail " + chip);
    assert.ok(c.w > 0 && Math.abs(c.x - name.x) < 20, chip + " on the drop");
    assert.ok(name.y + name.h <= c.y, chip + " covers the name of the drop");
  }
  assert.deepEqual(
    edge.logs.filter((l) => /Uncaught|Maximum update/.test(l)),
    [],
  );
  console.log("Editor view, selected time and marker clicks passed");
} finally {
  await suite.disconnectAndDiscard(edge, server);
}
