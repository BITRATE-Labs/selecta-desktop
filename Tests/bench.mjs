// How long an action takes to show and to take effect, in the real UI with a
// fake desk in headless Edge. Run `npm run build` first.
// Usage: node Tests/bench.mjs <scenario|all> [--runs N] [--json file]
//        [--compare file] [--dist folder]
import console from "node:console";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const play = '[data-id="play0"]';
const lit = `(()=>{const b=q('${play}'),c=getComputedStyle(b);return c.opacity==="1"&&c.backgroundColor===c.borderTopColor})()`;
const wave = `changed('[aria-label="1 beat detail"] canvas')`;
const meter = `changed('.vu[aria-label^="Channel 1"] canvas')`;
const stopped = `!snap.view.board.decks[0].playing`;
const playing = "snap.view.board.decks[0].playing";

// A scenario is a page, the state before each run, one action and named
// milestones. A milestone is a condition in the page, read on every frame.
// `changed` compares a canvas with how it looked before the action. A steady
// condition has to hold all the while.
const start = {
  query: "library=200",
  before: "desk.cut(0)",
  ready: stopped,
  act: { click: play },
  milestones: { lit, sound: playing, waveform: wave, meter },
  steady: { bright: `getComputedStyle(q('${play}')).opacity==="1"` },
};
const pause = {
  ...start,
  before: "if(!snap.view.board.decks[0].playing)desk.controller(0)",
  ready: `${playing}&&q('${play}').matches('.lit')`,
  milestones: {
    dark: `!q('${play}').matches('.lit')`,
    silent: stopped,
    still: wave.replace("changed", "still"),
  },
};
const room = { query: "library=200&room" };

// Another row each time, so that no picture is left over from the last run.
const load = {
  query: "library=200",
  before: "desk.loaded.clear();pick()",
  ready: "picked()&&!q('[data-id=play0]').disabled",
  act: { key: "1" },
  milestones: {
    title: "q('.deck.a h2').innerText===picked()",
    artist: "titled()&&/^Artist/.test(q('.deck.a .trackArtist').innerText)",
    tempo: "titled()&&q('.deck.a .tempo').innerText.includes('174')",
    cover: "titled()&&!!q('.deck.a .deckCover')?.complete",
    overview: `shown('.deck.a .overview')`,
    waveform: `shown('.stacked .a .wave')`,
    ready: "titled()&&!q('[data-id=play0]').disabled",
  },
  steady: { bright: `getComputedStyle(q('${play}')).opacity==="1"` },
  settle: 600,
};
const big = "library=12000";
const rows = (n) => `q('.current .rowCount').innerText==="${n}"&&listed()`;
const all = `q('.current [data-source=all]').click();fill('.current [aria-label=Search]','')`;
const search = {
  query: big,
  before: all + ";q('.current [aria-label=Search]').focus()",
  ready: rows(12005),
  act: { type: "Night Drive 119" },
  milestones: { results: rows(132) },
};
export const scenarios = {
  play: start,
  "play-key": { ...start, act: { key: "a" } },
  "play-controller": { ...start, act: { run: "desk.controller(0)" } },
  "play-room": { ...start, ...room },
  pause,
  "pause-controller": { ...pause, act: { run: "desk.controller(0)" } },
  "pause-key": { ...pause, act: { key: "a" } },
  "pause-room": { ...pause, ...room },
  load,
  // Prepared while its row was selected.
  "load-ready": {
    ...load,
    before: load.before + ";desk.loaded.add(pickedId())",
  },
  "load-big": { ...load, query: big },
  seek: {
    query: "library=200",
    before: "snap.view.board.decks[0].pos=48000*40;snap.token++",
    act: { click: ".deck.a .overview" },
    milestones: {
      needle: "moved('.deck.a .needle')",
      overview: "moved('.deck.a .past')",
      waveform: wave,
    },
  },
  search,
  "clear-filters": {
    query: big,
    before:
      "q('.current [data-source=all]').click();fill('.current [aria-label=Search]','Night Drive 119')",
    ready: rows(132),
    act: { click: ".current [data-id^=clear-filters]" },
    milestones: { rows: rows(12005) },
  },
  playlist: {
    query: big,
    before: all,
    ready: rows(12005),
    act: { click: '.current [data-source="mine-1"]' },
    milestones: { rows: rows(40) },
  },
  vault: {
    query: big + "&vault",
    before: all,
    ready: `!(${rows(1500)})&&listed()`,
    act: { click: ".current [data-source=vault]" },
    milestones: { rows: rows(1500) },
  },
};

// A signed-in account with files in its Vault.
const vault = `
{
  const prior=__TAURI_INTERNALS__.invoke;
  const me={member:"self",configured:true,vault:true,lab:false,stays:true,scopes:["vault:read","library:read","playlists:read"]};
  const entries=Array.from({length:1500},(_,i)=>({entry:"e"+i,id:(i+90000).toString(16).padStart(64,"0"),file:"f"+i,name:"Test Artist - Sample "+i+".wav",size:1e6,here:false}));
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(r?.cmd==="selecta"&&["account","session"].includes(r.op))return structuredClone(me);
    if(r?.cmd!=="selecta_vault")return prior(cmd,a);
    if(r.op==="plan")return {whole:false,paused:false,playlists:[],uploads:[],downloads:[]};
    if(r.op==="list")return {complete:true,folders:[{name:"Synthetic",owner:null,entries:structuredClone(entries)}]};
    return {running:false,background:false,transfers:[]};
  };
}
`;
// Installed before the app, so React reports its commits to it.
const recorder = `
window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,commits:0,inject:()=>1,onCommitFiberRoot(){this.commits++},onCommitFiberUnmount(){},onPostCommitFiberRoot(){}};
window.q=(s)=>document.querySelector(s);
window.listed=()=>!!q(".current [data-track]")&&q(".current [data-pane]")?.ariaBusy!=="true"&&q(".current")?.ariaBusy!=="true";
window.fill=(s,text)=>{const el=q(s);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,text);el.dispatchEvent(new Event("input",{bubbles:true}));};
let row=0,choice;
window.pick=()=>{choice=document.querySelectorAll(".current [data-track]")[3+(row++%11)];choice.click();};
window.picked=()=>choice?.querySelector(".rowTitle").innerText;
window.pickedId=()=>choice.dataset.track;
window.shown=(s)=>q(s)?.dataset.loadedId===pickedId()&&!!q(s).dataset.bins&&painted(s+" canvas");
window.titled=()=>q(".deck.a h2")?.innerText===picked();
window.bench=(()=>{
  let run;const looks=new Map();
  const look=(selector)=>{
    const c=q(selector);if(!c?.width||!c.height)return "";
    const s=look.canvas??=new OffscreenCanvas(48,16),g=s.getContext("2d",{willReadFrequently:true});
    g.clearRect(0,0,48,16);g.drawImage(c,0,0,48,16);
    return g.getImageData(0,0,48,16).data.join();
  };
  window.changed=(selector)=>{
    if(!looks.has(selector))looks.set(selector,look(selector));
    return look(selector)!==looks.get(selector);
  };
  window.painted=(selector)=>look(selector).split(",").some(n=>n>99&&n<255);
  const places=new Map();
  window.moved=(selector)=>{
    const now=getComputedStyle(q(selector)).transform;
    if(!places.has(selector))places.set(selector,now);
    return now!==places.get(selector);
  };
  // Two equal looks in a row can be a frame that came late.
  const last=new Map();
  window.still=(selector)=>{
    const [before,times]=last.get(selector)??["",0],now=look(selector);
    last.set(selector,[now,now===before?times+1:0]);
    return now===before&&times>0;
  };
  const begin=(e)=>{if(run&&!run.start)run.start=e?.timeStamp??performance.now();};
  for(const type of ["pointerdown","keydown","input"])addEventListener(type,begin,true);
  const observe=(type,use)=>new PerformanceObserver(l=>{if(run?.start)l.getEntries().forEach(use)}).observe({type});
  observe("longtask",e=>{run.tasks.push(e.duration)});
  observe("layout-shift",e=>{run.shift+=e.value});
  const step=()=>{
    if(!run)return;
    if(run.start){
      const at=performance.now()-run.start;
      run.frames++;
      for(const [name,test] of run.tests){
        const now=!!test(),seen=run.seen[name];
        if(now!==!!seen.now){seen.now=now;if(now){seen.at??=at;seen.last=at;seen.times++;}}
      }
      for(const [name,test] of run.steady)if(!test())run.broken[name]=(run.broken[name]??0)+1;
    }
    requestAnimationFrame(step);
  };
  return {
    arm(milestones,steady={}){
      looks.clear();places.clear();
      const read=(tests)=>Object.entries(tests).map(([name,code])=>[name,Function("return "+code)]);
      run={tasks:[],shift:0,frames:0,seen:{},broken:{},tests:read(milestones),steady:read(steady)};
      for(const [name,test] of run.tests)run.seen[name]={now:!!test(),times:0};
      this.commits=__REACT_DEVTOOLS_GLOBAL_HOOK__.commits;
      requestAnimationFrame(step);
    },
    begin,
    missing:()=>Object.keys(run.seen).filter(n=>run.seen[n].at==null||!run.seen[n].now),
    take(){
      const {start,seen,broken,frames,shift,tasks}=run;run=undefined;
      return {start,seen,broken,frames,shift,tasks,commits:__REACT_DEVTOOLS_GLOBAL_HOOK__.commits-this.commits};
    },
  };
})();
`;

// Count the frames the compositor drew, from the browser's own trace.
function drawnFrames({ socket, call }) {
  let drawn = 0;
  let ended;
  const hear = ({ data }) => {
    const { method, params } = JSON.parse(data);
    if (method === "Tracing.dataCollected")
      drawn += params.value.filter((e) => e.name === "DrawFrame").length;
    if (method === "Tracing.tracingComplete") ended?.();
  };
  socket.addEventListener("message", hear);
  return {
    start() {
      drawn = 0;
      return call("Tracing.start", {
        traceConfig: {
          includedCategories: ["disabled-by-default-devtools.timeline.frame"],
        },
      });
    },
    async stop() {
      const done = new Promise((ok) => (ended = ok));
      await call("Tracing.end");
      await done;
      return drawn;
    },
  };
}

async function once(desk, scenario, frames) {
  const { e, call, key, until } = desk;
  const { act, milestones, steady, before, ready } = scenario;
  if (before) await e(before + ";0");
  if (ready) await until(ready);
  // Let the last run's meters fall and its waveforms rest.
  await delay(1200);
  let mouse;
  if (act.click) {
    mouse = await e(
      `(()=>{const r=q(${JSON.stringify(act.click)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,button:"left",clickCount:${act.count ?? 1}}})()`,
    );
    await call("Input.dispatchMouseEvent", {
      ...mouse,
      type: "mouseMoved",
      button: "none",
    });
    await delay(150);
  }
  await frames.start();
  await e("desk.traceWaves()");
  await e(
    `bench.arm(${JSON.stringify(milestones)},${JSON.stringify(steady ?? {})})`,
  );
  if (act.run) await e("bench.begin();" + act.run + ";0");
  if (act.key) await key(act.key);
  if (act.type) await call("Input.insertText", { text: act.type });
  if (mouse) {
    await call("Input.dispatchMouseEvent", { ...mouse, type: "mousePressed" });
    await delay(40);
    await call("Input.dispatchMouseEvent", { ...mouse, type: "mouseReleased" });
  }
  await until("!bench.missing().length").catch(async (error) => {
    throw Error("Never seen: " + (await e("bench.missing().join()")), {
      cause: error,
    });
  });
  // Long enough to see a flicker after the last milestone.
  await delay(scenario.settle ?? 300);
  const run = await e("bench.take()");
  const waves = motion(await e("desk.drawnWaves()"), run.start);
  return { ...run, ...waves, drawn: await frames.stop() };
}

// How the picture moved from the action on, in ms of music. A stop may not
// pull it back, nor push it on by more than the time since the last frame.
function motion(rows, start) {
  let back = 0;
  let jump = 0;
  for (let n = 1; n < rows.length; n++) {
    if (rows[n][0] < start) continue;
    const moved = rows[n][1] - rows[n - 1][1];
    back = Math.max(back, -moved);
    jump = Math.max(jump, moved - (rows[n][0] - rows[n - 1][0]));
  }
  return { back, jump };
}

const middle = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
const pair = (list) => [middle(list), Math.max(...list)].map(Math.round);
export function summary(runs) {
  const rows = {};
  for (const name of Object.keys(runs[0].seen)) {
    rows[name + " ms"] = pair(runs.map((r) => r.seen[name].at));
    const times = Math.max(...runs.map((r) => r.seen[name].times - 1));
    if (times)
      rows[name + " flickers"] = [
        middle(runs.map((r) => r.seen[name].times - 1)),
        times,
      ];
  }
  for (const name of new Set(runs.flatMap((r) => Object.keys(r.broken))))
    rows["not " + name + " frames"] = pair(
      runs.map((r) => r.broken[name] ?? 0),
    );
  rows["waveform back ms"] = pair(runs.map((r) => r.back));
  rows["waveform jump ms"] = pair(runs.map((r) => r.jump));
  rows["frames drawn"] = pair(runs.map((r) => r.drawn));
  rows["React commits"] = pair(runs.map((r) => r.commits));
  rows["blocked ms"] = pair(
    runs.map((r) => r.tasks.reduce((a, b) => a + b, 0)),
  );
  rows["layout shift"] = [
    middle(runs.map((r) => r.shift)),
    Math.max(...runs.map((r) => r.shift)),
  ].map((n) => +n.toFixed(4));
  return rows;
}

function print(name, rows, old) {
  const line = (cells) =>
    console.log(
      cells
        .map((c, i) => (i ? String(c ?? "").padStart(9) : c.padEnd(22)))
        .join(""),
    );
  console.log();
  line([name, "median", "worst", ...(old ? ["was", "worst"] : [])]);
  for (const row of new Set([...Object.keys(rows), ...Object.keys(old ?? {})]))
    line([row, ...(rows[row] ?? ["", ""]), ...(old?.[row] ?? [])]);
}

export async function bench(names, { runs = 9, dist } = {}) {
  const desk = await openDesk("bench", null, () => dist);
  const results = {};
  try {
    await desk.install(recorder + live + `if(ask.has("vault"))${vault.trim()}`);
    const frames = drawnFrames(desk.edge.page);
    for (const name of names) {
      const scenario = scenarios[name];
      await desk.navigate(scenario.query + "&bench=" + name);
      await desk.until("document.querySelectorAll('[data-track]').length>3");
      await delay(1500);
      const all = [];
      // The first press also loads code. It is not what a DJ feels all night.
      for (let n = 0; n <= runs; n++)
        all.push(await once(desk, scenario, frames));
      results[name] = summary(all.slice(1));
    }
    if (desk.edge.logs.length)
      console.log(desk.edge.logs.slice(0, 5).join("\n"));
  } finally {
    await desk.dispose();
  }
  return results;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      runs: { type: "string", default: "9" },
      json: { type: "string" },
      compare: { type: "string" },
      dist: { type: "string" },
    },
  });
  const all = Object.keys(scenarios);
  const names = positionals.includes("all") ? all : positionals;
  if (!names.length || names.some((n) => !all.includes(n))) {
    console.log("Scenarios: " + all.join(", ") + ", all");
    process.exit(1);
  }
  const old =
    values.compare && JSON.parse(readFileSync(values.compare, "utf8"));
  const results = await bench(names, { runs: +values.runs, dist: values.dist });
  for (const name of names) print(name, results[name], old?.[name]);
  if (values.json) writeFileSync(values.json, JSON.stringify(results, null, 1));
}
