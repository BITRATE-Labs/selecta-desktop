// A friend's cursor in the real UI: two windows of another size, view, text
// size and number of decks. Sweeps the pointer over the whole of each window.
// The other one must always show it, on the same control if it has it too.
// Run `npm run build` first. Usage: node Tests/pointers-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { measureGaps, checkGaps } from "./pointer-gaps.mjs";
const STEP = 40;
const suite = viewFixture("pointers", process.argv[2]);
// The pictures in Visuals are windows too, without a page.
const lab = `
{const {mode,...page}=JSON.parse(ask.get("page"));
localStorage.setItem("selecta-desktop.desk.2",JSON.stringify({mode,pages:{[mode]:page}}));}
joinRoom();
snap.pads.banks=n8(()=>"jump");
catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
window.out=[];
{const inner=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=(cmd,a)=>{
 if(a?.req?.cmd!=="pointer")return inner(cmd,a);
 out.push(a.req.point);return Promise.resolve(null)};}
// What an element is called, without the page's own code.
const key=(el)=>el.dataset.point??el.dataset.midi??
 (el.parentElement.closest("[data-point]")?.dataset.point??"")+"/"+(el.dataset.pointerGroup?"group:"+el.dataset.pointerGroup:el.dataset.id??el.dataset.agent);
const named="[data-point],[data-midi],[data-id],[data-agent],[data-pointer-group]";
// The names under a place, innermost first.
window.under=(x,y)=>{const all=document.elementsFromPoint(x,y);
 return all.filter(el=>el.matches(named)&&(el.dataset.point||el.contains(all[0]))).flatMap(el=>{
  const n=/^(wave|detail|overview)(\\d)$/.exec(el.dataset.point??"")?.[2];
  return [key(el),...n?["wave","detail","overview","deck"].map(k=>k+n):[]]})};
// Two places of one name would send the cursor to the wrong one.
window.twice=()=>{const all=[...document.querySelectorAll(named)].filter(el=>el.getClientRects().length).map(key);
 return all.filter((k,i)=>all.indexOf(k)!==i)};
// Shows a friend's cursor and says where it is and what it could be on.
let seq=0;
window.show=async(point,names=[])=>{
 snap.room.group.pointers=point&&[{role:"dj-2",pulse:0,...point,seq:++seq}];snap.token++;
 const want=String(seq);
 dispatchEvent(new Event("desk-changed"));
 for(let i=0;i<4;i++)await new Promise(requestAnimationFrame);
 const arrow=document.querySelector(".friendPointer:not([hidden])");
 if(!arrow)return {};
 const {x,y}=arrow.getBoundingClientRect();
 const seen=[[x+2,y+6],...[arrow.querySelector("bdi").getBoundingClientRect()].map(r=>[r.x+r.width/2,r.y+r.height/2])]
  .some(([x,y])=>document.elementFromPoint(x,y)?.closest(".friendPointer"));
 const byName=new Map();
 for(const el of document.querySelectorAll(named)){
  const k=key(el);if(!names.includes(k)||byName.has(k))continue;
  const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;
  // Scrolled away is not there.
  const u=document.elementsFromPoint(r.x+r.width/2,r.y+r.height/2);
  if(u.some(e=>e===el||el.contains(e)))byName.set(k,[r,el.dataset.point||el.dataset.pointerGroup?"area":"control"]);
 }
 const on=names.find(k=>byName.has(k)),[r,kind]=byName.get(on)??[,"window"];
 return {x,y,seen,away:arrow.dataset.away==="true",on,kind,
  inside:!r||x>r.left-2&&x<r.right+2&&y>r.top-2&&y<r.bottom+2};
};
addEventListener("DOMContentLoaded",()=>document.head.insertAdjacentHTML("beforeend","<style>.friendPointer *{pointer-events:auto!important}</style>"));
`;
const server = await suite.serve();
const edges = [];
const start = async (name, width, height, query, page) => {
  const edge = await suite.open(name);
  edges.push(edge);
  const { call, evaluate, shot } = edge.page;
  await installDesk(call, mock + `if(ask.has("page")){${lab}}`, width, height);
  // The cursor stands still at once.
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=300&${query}&page=${encodeURIComponent(JSON.stringify(page))}`,
  });
  const until = async (test) => {
    for (const end = Date.now() + 30000; !(await evaluate(test));) {
      if (Date.now() > end) throw Error(name + " timed out: " + test);
      await delay(50);
    }
  };
  await until(`!!document.querySelector('[data-point="tracks-0"]')`);
  await delay(1500);
  // A real mouse. Answers with what the page sent and what lies there.
  const move = async (x, y) => {
    const n = await evaluate("out.length");
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    return evaluate(
      `new Promise((ok,fail)=>{
        const deadline=performance.now()+3000;
        const look=()=>{
          const point=out.at(-1),win=point?.places.at(-1);
          // A 500 ms heartbeat may arrive between reading the length and the move.
          if(out.length>${n}&&win&&Math.abs(win[1]-${x}*1000/innerWidth)<1.5&&Math.abs(win[2]-${y}*1000/innerHeight)<1.5)
            return ok({point,names:under(${x},${y})});
          if(performance.now()>deadline)return fail(Error("Missing move at ${x}, ${y}: "+JSON.stringify(point)));
          setTimeout(look,4);
        };look();
      })`,
    );
  };
  const show = (point, names) =>
    evaluate(`show(${JSON.stringify(point)},${JSON.stringify(names ?? [])})`);
  const press = (id) =>
    evaluate(`document.querySelector('[data-id="${id}"]').click()`);
  const middle = (selector) =>
    evaluate(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
    );
  const mouse = (type, [x, y], held) =>
    call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      clickCount: 1,
      ...(held && {
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
      }),
    });
  return {
    name,
    mouse,
    width,
    height,
    call,
    evaluate,
    shot,
    until,
    move,
    show,
    press,
    middle,
  };
};
const sweep = async (from, to) => {
  const points = [];
  await from.evaluate("void (out.length=0)");
  for (let y = 1; y < from.height; y += STEP)
    for (let x = 1; x < from.width; x += STEP)
      points.push({ x, y, ...(await from.move(x, y)) });
  const wrong = [];
  const kinds = { control: 0, area: 0, window: 0 };
  for (let n = 0; n < points.length; n += 100) {
    const part = points.slice(n, n + 100);
    const seen = await to.evaluate(
      `(async()=>{const all=[];for(const p of ${JSON.stringify(part)})all.push(await show(p.point,p.names));return all})()`,
    );
    seen.forEach((s, i) => {
      kinds[s.kind]++;
      if (!s.seen || s.away || !s.inside)
        wrong.push({ ...part[i], point: undefined, s });
    });
  }
  console.log(
    `${from.name} to ${to.name}: ${points.length} places,`,
    Object.entries(kinds)
      .map(([k, n]) => `${k} ${((100 * n) / points.length).toFixed(1)}%`)
      .join(", "),
    `· at most ${Math.max(...points.map((p) => p.point.places.length))} names`,
  );
  assert.deepEqual(
    wrong.slice(0, 12).map((w) => JSON.stringify(w)),
    [],
    wrong.length + " wrong places",
  );
};
try {
  const large = await start("large", 1600, 940, "decks=4&visuals", {
    mode: "stack",
    deckCount: 4,
  });
  const small = await start("small", 1180, 760, "decks=6&text=125", {
    mode: "mix",
    deckCount: 6,
    locked: true,
  });
  for (const desk of [large, small])
    assert.deepEqual(await desk.evaluate("twice()"), []);
  const compact = await start("compact", 1060, 738, "decks=2&text=115", {
    mode: "stack",
    deckCount: 2,
    pads: true,
    parts: true,
    transport: "snap",
  });
  const gaps = [
    ...(await measureGaps(large, small)),
    ...(await measureGaps(large, compact)),
  ];
  checkGaps(gaps);
  await sweep(large, small);
  await sweep(small, large);

  // The bar between the decks and the library.
  await large.show();
  await small.show();
  const bar = await large.middle('[data-id="resize-library"]');
  const there = await small.show((await large.move(...bar)).point, [
    "/resize-library",
  ]);
  assert.ok(
    there.seen && there.inside && there.kind === "control",
    JSON.stringify(there),
  );
  await large.shot("bar-here");
  await small.shot("bar-there");

  // Held, it stays on the bar, and goes once let go outside the window.
  const settled = (desk) => delay(700).then(() => desk.evaluate("out.at(-1)"));
  const [grip] = (await large.move(...bar)).point.places;
  await large.mouse("mousePressed", bar, true);
  await large.evaluate("void (out.length=0)");
  for (const y of [bar[1] - 40, bar[1] - 90, -20])
    await large.mouse("mouseMoved", [bar[0], y], true);
  await delay(700);
  for (const { places } of await large.evaluate("out"))
    assert.equal(places[0][0], grip[0], "off the held bar");
  await large.mouse("mouseReleased", [bar[0], -20], true);
  assert.deepEqual((await settled(large)).places, []);

  // A dragged track: where the hand is, also when the drag ends.
  const row = await large.middle('[data-point="tracks-0"] [draggable=true]');
  const list = (await large.move(...row)).point.target;
  const mixer = await large.middle('[data-point="mixer"]');
  await large.mouse("mousePressed", row, true);
  await large.mouse("mouseMoved", [row[0] + 9, row[1]], true);
  await large.mouse("mouseMoved", mixer, true);
  await delay(100);
  await large.evaluate("void (out.length=0)");
  for (let i = 1; i < 9; i++)
    await large.mouse("mouseMoved", [mixer[0] + i * 3, mixer[1]], true);
  await large.mouse("mouseReleased", [mixer[0] + 24, mixer[1]], true);
  assert.ok((await settled(large)).places.length);
  for (const { places } of await large.evaluate("out"))
    assert.ok(
      places.length && !places.some(([id]) => id === list),
      "back in the list",
    );

  // A finger leaves its cursor where it was.
  await large.call("Emulation.setTouchEmulationEnabled", { enabled: true });
  const [x0, y0] = row;
  const touch = (type, touchPoints) =>
    large.call("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x: x0, y: y0 }]);
  await touch("touchEnd", []);
  assert.ok((await settled(large)).places.length);
  await large.call("Emulation.setTouchEmulationEnabled", { enabled: false });

  // A fast hand: at most one message per 40 ms.
  const [ms, sent] = await small.evaluate(`(async()=>{
    const from=performance.now(),n=out.length,el=document.querySelector('[data-point="mixer"]');let t;
    for(let i=0;(t=performance.now()-from)<1000;i++){
      el.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,isPrimary:true,clientX:300+i%200,clientY:300}));
      if(i%20===0)await new Promise(ok=>setTimeout(ok));
    }
    return [t,out.length-n]})()`);
  assert.ok(sent > 5 && sent <= ms / 40 + 1, sent + " messages in " + ms);

  // A press rings once, on the control.
  const play = await small.middle('[data-midi="a.play"]');
  await small.move(...play);
  await small.evaluate("void (out.length=0)");
  for (const type of ["mousePressed", "mouseReleased"])
    await small.call("Input.dispatchMouseEvent", {
      type,
      x: play[0],
      y: play[1],
      button: "left",
      clickCount: 1,
    });
  await delay(1300);
  const resting = await small.evaluate("out");
  assert.deepEqual([resting[0].click, resting[1].click], [true, false]);
  assert.ok(resting[0].target, "the radio page needs its control");
  // Resting, it stays: the room forgets a pointer after 1.8 s of silence.
  assert.ok(resting.length >= 3 && resting.length <= 5, resting.length + "");

  // A menu over the decks: seen, and never a press on what it hides.
  await large.press("menu-Library");
  await large.until(`!!document.querySelector(".menuList")`);
  const item = await large.move(...(await large.middle(".menuList button")));
  assert.ok((await small.show(item.point, item.names)).seen);
  await large.press("menu-Library");

  // A page over the decks: dimmed, and still where it was last seen.
  const last = await small.show((await large.move(...bar)).point);
  await large.press("menu-Session");
  await large.press("recording-settings");
  await large.until(`!!document.querySelector("dialog[open]")`);
  for (const at of [
    [800, 400],
    [300, 700],
  ]) {
    const { point } = await large.move(...at);
    assert.deepEqual([point.target, point.places.length], [0, 1]);
    const s = await small.show(point);
    assert.deepEqual([s.away, s.seen, s.x, s.y], [true, true, last.x, last.y]);
  }
  await small.shot("away");
  await large.evaluate(`document.querySelector("dialog[open]").close()`);

  // The other way round: Visuals here, the friend at the decks.
  const [play0, fader0] = [
    (await small.move(...(await small.middle('[data-midi="a.play"]')))).point,
    (await small.move(...(await small.middle('[data-midi="a.fader"]')))).point,
  ];
  const was = await large.show(play0);
  const visuals = (what) =>
    large.evaluate(
      `document.querySelector('[data-agent="visuals.${what}"]').click()`,
    );
  await visuals("open");
  await large.until(`!!document.querySelector(".vjDesk:not([inert])")`);
  const rest = await large.show(fader0);
  assert.deepEqual(
    [was.away, rest.away, rest.x, rest.y],
    [false, true, was.x, was.y],
  );
  await visuals("close");
  await large.until(`!document.querySelector(".vjDesk:not([inert])")`);
  assert.equal((await large.show(fader0)).away, false);

  // It goes with the pointer.
  await large.move(...bar);
  await large.mouse("mouseMoved", [-5, 400]);
  const gone = await settled(large);
  assert.deepEqual([gone.target, gone.places], [0, []]);
  assert.deepEqual(await small.show(), {});
  for (const { logs } of edges) assert.deepEqual(logs, []);
  console.log("Pointer checks passed. Pictures: " + suite.shots);
} finally {
  for (const edge of edges) edge.close();
  server.close();
}
