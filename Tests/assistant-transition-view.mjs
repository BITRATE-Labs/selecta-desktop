// Planned transitions on a desk that performs launch, cues and moves on a
// clock of its own, like the audio engine. `rate` runs that clock faster.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-transition");
const { install, e, until, shot, size, dispose, edge } = desk;
const { q, click, send, done, confirm, boot, open, choose } =
  chatControls(desk);
const setup =
  scene +
  `
{
  const hz=48000, board=snap.view.board, decks=board.decks;
  const bar=bpm=>240*hz/bpm;
  catalog.private_tracks=[];
  snap.room.online=true;
  board.cross=0;
  board.tempo_master=null;
  window.rate=1;
  [["Alpha",174,32],["Bravo",172,40],["Charlie",174,20.25],["Delta",174,32]].forEach(([name,bpm,lead],i)=>{
    const t=songs[10+i],drop=Math.round(1234+lead*bar(bpm))+(i===1&&ask.has("offbeat")?7000:0);
    Object.assign(t,{title:"Plan "+name,primary_drop:drop,marks:{bpm,grid:1234,cue:0,drop}});
    t.phrases=[{at:drop,kind:"drop",origin:"manual"},{at:drop+Math.round(32*bar(bpm)),kind:"phrase",origin:"manual"}];
  });
  window.log=[];window.fail="";window.plans=[];window.synced=false;window.lead=0;window.wall=0;
  // Keep one kind of answer back until the test lets it go.
  window.hold="";
  const held=[];
  window.holding=()=>held.length;
  window.release=(kind,next="")=>{hold=next;for(const h of held.splice(0))if(!kind||h.kind===kind)h.go();else held.push(h);};
  const gate=async(kind,answer)=>{
    if(hold===kind)await new Promise(go=>held.push({kind,go}));
    return answer;
  };
  // What only the analysis knows. The library row and the deck show it later.
  const facts={};
  if(ask.has("bare"))songs.slice(10,14).forEach(t=>{
    facts[t.id]={primary_drop:t.primary_drop,phrases:t.phrases};
    t.marks={...t.marks,drop:0};delete t.primary_drop;delete t.phrases;
  });
  // Bravo was imported with a drop. Its measured beats are 62 ms later.
  const imported=ask.has("imported")?songs[11]:undefined,measured=4234;
  if(imported){
    imported.meta={SelectaGridSource:"provider"};
    imported.marks={...imported.marks,drop:facts[imported.id].primary_drop};
  }
  const shift=d=>d.marks.grid-1234;
  const shown=window.showFile;
  window.showFile=id=>({...shown(id),...facts[id]});
  const status=window.mixer={state:"idle",revision:0,finished:0,total:0};
  let sheet;
  const stop=why=>{status.state=why;status.revision++;sheet=undefined;};
  const speed=i=>{const d=decks[i],own=d.held_bpm??d.marks.bpm*(1+d.pitch/100);return own/d.marks.bpm;};
  const current=t=>{
    const d=decks[t.side];
    if(d.id!==t.id||d.rev!==t.rev||d.starts!==t.starts)throw Error("A scheduled deck changed");
    return d;
  };
  const start=side=>{
    const d=decks[side];
    if(d.playing)throw Error("Already playing");
    d.playing=true;d.starts++;
    (window.began??=[]).push([side+1,wall]);
    for(const x of [sheet.reference,...sheet.steps.map(s=>s.deck),...sheet.cues.map(c=>c.deck)])if(x.side===side)x.starts++;
  };
  // A manual change on a deck with work left ends the plan.
  window.guards=side=>!!sheet&&(sheet.reference.side===side||[...sheet.steps,...sheet.cues].some(x=>!x.done&&x.deck.side===side));
  window.touch=(side,op,value)=>{if(guards(side))stop("takeover");decks[side][op]=value;snap.token++;};
  function perform(){
    if(performance.now()>sheet.until)return stop("expired");
    if(sheet.launch.length){const all=sheet.launch;sheet.launch=[];all.forEach(t=>start(t.side));}
    const ref=current(sheet.reference);
    for(const s of sheet.steps){
      if(s.done||ref.pos<s.start)continue;
      const p=Math.min(1,(ref.pos-s.start)/(s.end-s.start));
      current(s.deck)[s.control]=p===1?s.to:s.from+(s.to-s.from)*p;
      s.done=p===1;
    }
    for(const c of sheet.cues){
      if(c.done||ref.pos<c.at)continue;
      const {side}=c.deck,d=current(c.deck);
      if(c.action==="start"){
        d.pos=c.point+(ref.pos-c.meets)*speed(side)/speed(sheet.reference.side);
        if(d.pos<0)throw Error("Choose a later point on this deck");
        start(side);
      } else d.playing=false;
      c.done=true;
    }
    const events=[...sheet.steps,...sheet.cues];
    status.finished=events.filter(x=>x.done).length;
    if(status.finished===events.length){status.state="finished";sheet=undefined;}
  }
  let last=performance.now();
  setInterval(()=>{
    const now=performance.now(),n=Math.round((now-last)*hz/1000*rate);last=now;
    snap.view.at+=n;wall=snap.view.at;
    decks.forEach((d,i)=>{if(d.playing)d.pos+=n*speed(i);});
    if(sheet)try{perform();}catch(error){window.broke=String(error);stop("takeover");}
    snap.token++;
  },16);
  // Bars from each playing deck to its own drop.
  const dropOf=d=>facts[d.id]?facts[d.id].primary_drop+shift(d):d.marks.drop;
  window.ahead=()=>decks.slice(0,4).map(d=>d.playing?(dropOf(d)-d.pos)/bar(d.marks.bpm):null);
  // What the deck finds for the grid it has now.
  function measure({side,id}){
    const d=decks[side],{phrases,primary_drop}=showFile(id),by=facts[id]?shift(d):0;
    return {
      phrases:(phrases??[]).map(p=>({...p,at:p.at+by})),
      primary_drop:primary_drop==null?primary_drop:primary_drop+by,
      onGrid:true,
      analysis:id===imported?.id?{grid:measured,bpm:d.marks.bpm,recommended:true}:null,
    };
  }
  function regrid({side,id,rev,marks}){
    const d=decks[side];
    if(d.id!==id||d.rev!==rev||d.playing)throw Error("Stale edit");
    if(guards(side))stop("takeover");
    songs.find(t=>t.id===id).marks=d.marks={...d.marks,...marks};
    snap.token++;
    return null;
  }
  function install(r){
    if(!r.approved||r.revision!==status.revision)throw Error("Stale plan");
    const {reference,steps,launch=[],cues=[]}=structuredClone(r);
    if(steps.length>48||cues.length>16)throw Error("Too much");
    const ref=current(reference);
    if(!ref.playing&&!launch.some(t=>t.side===reference.side))throw Error("Choose a running reference deck");
    launch.forEach(t=>{if(current(t).playing)throw Error("A deck in the start changed");});
    for(const {side,...set} of r.levels)if(Object.entries(set).some(([k,v])=>Math.abs(decks[side][k]-v)>0.0001))throw Error("A planned level changed");
    const old=plans.at(-1);
    const seen=new Map();
    for(const s of [...steps].sort((a,b)=>a.start-b.start)){
      const d=current(s.deck),key=s.deck.side+s.control;
      if(Object.keys(s).sort().join()!=="control,deck,end,from,start,to")throw Error("unknown field");
      if(![s.start,s.end].every(Number.isInteger)||s.end<=s.start||s.end>=ref.length)throw Error("Timing is outside the remaining track");
      s.done=s.end<ref.pos;
      const from=seen.get(key)??(s.start<ref.pos?s.from:d[s.control]);
      if(Math.abs(from-s.from)>0.0001)throw Error("A planned level changed");
      if(s.start<ref.pos&&!old?.steps.some(x=>x.start===s.start&&x.end===s.end))throw Error("A move already started");
      seen.set(key,s.to);
    }
    for(const c of cues){
      const d=current(c.deck);
      if(c.at<ref.pos||c.at>=ref.length||c.action==="start"&&d.playing)throw Error("Check the cues");
      if(c.action==="start"&&c.point<d.pos)throw Error("Choose upcoming cues on both decks");
    }
    plans.push(structuredClone(r));
    log.push("plan "+launch.map(t=>t.side+1).join("")+"/"+cues.length+"/"+steps.length);
    sheet={reference,steps,launch,cues,until:performance.now()+12000};
    Object.assign(status,{state:"running",revision:r.revision+1,finished:0,total:steps.length+cues.length});
    return {...status};
  }
  function move(m){
    const d=decks[m.side];
    if(d.id!==m.id||d.rev!==m.rev||d.playing!==m.expected_playing)throw Error("Stale edit");
    const eject=()=>{Object.assign(d,{id:blank,rev:d.rev+1,length:0,pos:0,starts:0});snap.token++;};
    // The screen may still show the track when the desk has answered.
    if(m.op==="unload")window.lag?setTimeout(eject,lag):eject();
    else if(m.op==="seek")d.pos=m.value;
    else if(m.op==="pause")d.playing=false;
    else if(m.op==="sync"){d.held_bpm=board.decks[d.leader].marks.bpm;d.sync=false;}
    else if(m.op==="reset_pitch"){delete d.held_bpm;d.pitch=0;}
    else if(m.op==="pitch"){
      // The desk keeps a synced tempo until the fader has met it.
      const target=100*(speed(m.side)-1);
      if(Math.abs(m.value-target)<=d.range/100||(m.value-target)*(d.pitch-target)<=0)delete d.held_bpm;
      d.pitch=m.value;
    } else d[m.op]=m.value;
  }
  const api=window.__TAURI_INTERNALS__,original=api.invoke;
  api.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(cmd!=="request")return original(cmd,a);
    if(r.cmd==="control"&&r.change.op==="select"){
      const {side}=r.change,d=decks[side];
      log.push("load"+(side+1));
      if(fail==="hold"+(side+1))return null;
      if(fail==="load"+(side+1)){
        Object.assign(d,{id:r.change.id,rev:d.rev+1,length:0,pos:0});
        snap.room.loading_error[side]=[d.id,d.rev,"Could not read the file"];
        snap.token++;
        return null;
      }
      await gate("load");
      const answer=await original(cmd,a);
      Object.assign(d,{playing:false,starts:0,pitch:0,sync:synced&&side!==lead,leader:lead,length:hz*300,holding:false});
      delete d.held_bpm;
      return answer;
    }
    if(r.op==="assistant_clock"){
      if(r.action==="cancel")stop("cancelled");
      else if(r.renew===status.revision&&sheet)sheet.until=performance.now()+12000;
      return {...status};
    }
    if(r.cmd==="edit"&&r.automatic)return regrid(r);
    if(r.cmd==="analysis"&&!r.library){
      await gate("measure"+(r.side+1));
      return measure(r);
    }
    if(r.cmd==="analysis"&&r.library)return gate("analysis",await original(cmd,a));
    if(r.op==="assistant_plan"){
      try{await gate("sheet");return await gate("plan",install(r));}catch(error){window.broke=String(error);throw error;}
    }
    if(r.op!=="assistant_moves")return original(cmd,a);
    if(!r.approved||(r.revision!=null&&r.revision!==status.revision))throw Error("Stale move");
    writes.push(r);
    log.push(r.actions.map(x=>x.op+(x.side+1)).join("+"));
    r.actions.forEach(move);
    snap.token++;
    return gate(r.actions[0].op,{ok:true,results:r.actions.map(()=>({accepted:true}))});
  };
}
`;
const find = 'tool("search",{query:"Plan"})';
const end = ',final("End of test")';
const ref = {};
const line = ".askLive .askNow";
const plan = "[data-id=assistant-plan]";
const play =
  "[data-id=assistant-transition] [data-id=assistant-transition-start]";
const stop = "[data-id=assistant-live-stop]";
const now = () => e(q(line) + "?.textContent");
const says = (text) =>
  until(`${q(line)}?.textContent.includes(${JSON.stringify(text)})`);
let n = 0;
async function prepare(state = "", member = "plans-" + ++n, more = "") {
  await boot(`member=${member}&decks=4${more}`);
  await e(
    `{const board=snap.view.board,decks=board.decks;const empty=(...l)=>l.forEach(i=>Object.assign(decks[i],{id:blank,length:0,pos:0,playing:false,starts:0}));const on=(i,k,pos)=>Object.assign(decks[i],{id:songs[k].id,marks:songs[k].marks,length:14400000,pos});${state};snap.token++;0}`,
  );
  await open();
  await choose("auto");
  await send("look", find + end);
  await done("End of test");
  const rows = await e("asked.at(-1).context.results[0].result.rows");
  // Tracks on the decks take the first handles, so read them every time.
  for (const { id, title } of rows) ref[title] = id;
}
/** The last tool result, once every scripted step has been used. */
async function answered() {
  await until(
    '!turn.length&&!document.querySelector(".askStatus")&&!document.querySelector("[data-id=assistant-approve]")',
  );
  await done("End of test");
  return e("asked.at(-1).context.results.at(-1).result");
}
async function ask(question, steps) {
  await e("log.length=0;0");
  await send(question, `${find},${steps}${end}`);
  return {
    result: await answered(),
    log: await e("log.slice()"),
  };
}
const transition = (args) => `tool("transition",${JSON.stringify(args)})`;
const move = (deck, control, to, bar, bars) => ({
  deck,
  control,
  to,
  bar,
  bars,
});
const triple = () => ({
  decks: [
    { deck: 1, track: ref["Plan Alpha"], leave: 8 },
    { deck: 2, track: ref["Plan Bravo"], low: 0 },
    { deck: 3, track: ref["Plan Charlie"], low: 0, fader: 0.8, enter: -8 },
  ],
  moves: [
    move(1, "low", 0, 0),
    move(2, "low", 1, 0),
    move(1, "fader", 0, 4, 4),
    move(2, "low", 0, 8),
    move(3, "low", 1, 8),
  ],
});
const levels = () =>
  e("snap.view.board.decks.slice(0,4).map(d=>[d.playing,d.fader,d.low])");
/** Every deck that plays is the same number of bars from its own drop. */
async function together(decks) {
  // The status shows the plan just before the clock's first step.
  await until(`ahead().filter(b=>b!=null).length===${decks}`);
  const bars = (await e("ahead()")).filter((b) => b != null);
  assert.ok(
    bars.every((b) => Math.abs(b - bars[0]) < 0.001),
    JSON.stringify(bars),
  );
}

const reachable = (selector) =>
  e(`(()=>{const b=${q(selector)};if(!b)return false;b.scrollIntoView({block:"nearest"});
    const r=b.getBoundingClientRect();
    return r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})()`);
async function everySize(name, selectors) {
  for (const [width, height] of [
    [420, 300],
    [760, 432],
    [990, 540],
    [1440, 900],
  ])
    for (const scale of [1, 1.5, 2.25]) {
      await size(width, height);
      await e(
        `document.documentElement.style.setProperty('--text-scale','${scale}')`,
      );
      await delay(60);
      for (const selector of selectors)
        assert.ok(
          await reachable(selector),
          `${selector} at ${width}×${height}, text ${scale}`,
        );
      assert.ok(
        await e(
          "[...document.querySelectorAll('.askLive, .askLiveLine, .askRun, .askLane, .askEvents li, .askSaved li')].every(n=>n.scrollWidth<=n.clientWidth+1)",
        ),
        `Overflow at ${width}×${height}, text ${scale}`,
      );
      if (scale === 2.25 ? width < 800 : scale === 1)
        await shot(`${name}-${width}-${scale}`);
    }
  await size(1440, 900);
  await e("document.documentElement.style.setProperty('--text-scale','1')");
  await delay(60);
}

try {
  await install(setup);

  // Plan a triple on empty decks. Nothing moves until Start.
  await prepare("empty(0,1,2,3)");
  let { log, result } = await ask(
    "prepare a triple",
    transition({ action: "plan", ...triple() }),
  );
  assert.equal(result.error, undefined, result.error);
  assert.deepEqual(log, []);
  assert.equal(await e("writes.length"), 0);
  assert.match(result.state, /nothing was changed/);
  assert.equal(result.decks[0].track, "Plan Alpha / Artist 6");
  assert.match(await now(), /^Transition ready · 3 decks · 24 bars$/);
  await shot("ready");
  await click(plan);
  assert.equal(await e('document.querySelectorAll(".askLane svg").length'), 3);
  assert.match(
    await e(q(".askLane:nth-child(2) svg") + ".ariaLabel"),
    /^Deck 2 fader and bass\. Deck 2 starts at bar −16, Deck 2 bass to 1 at bar 0/,
  );
  await shot("ready-plan");
  await everySize("ready", [
    play,
    plan,
    ".askLane svg",
    ".askEvents li:last-child",
  ]);
  await ask("keep it", transition({ action: "save", name: "Rainy triple" }));
  assert.match(await now(), /^Transition ready “Rainy triple”/);

  // Start it from the panel. The desk does the rest.
  await e("log.length=0;synced=true;0");
  await click(play);
  await says("Bar −16 · deck 3 in at −8");
  log = await e("log.slice()");
  assert.deepEqual(log.slice(0, 3), ["load1", "load2", "load3"]);
  // Tempo Sync goes off. It already gave deck 2 the tempo of deck 1.
  assert.equal(log[3], "seek1+sync2+low2+seek2+sync3+fader3+low3+seek3");
  assert.equal(log[4], "plan 12/2/5");
  assert.equal(log.length, 5);
  await until("!!window.began");
  assert.deepEqual(
    await e("began.map(([d])=>d)"),
    [1, 2],
    "Two decks start on one frame",
  );
  assert.equal(await e("new Set(began.map(([,at])=>at)).size"), 1);
  await together(2);
  await e("rate=6;0");
  await says("bass to deck 2 at 0");
  await until("snap.view.board.decks[2].playing");
  await together(3);
  await e("rate=0;0");
  await delay(600);
  await shot("running");
  await everySize("running", [stop, plan, ".askLane svg"]);
  await e("rate=6;0");
  await says("deck 1 fader to 0 at 4");
  const swapped = await levels();
  assert.deepEqual(
    swapped.map((l) => l[2]),
    [0, 1, 0, 1],
  );
  await until('mixer.state==="finished"');
  await says("Transition complete");
  assert.deepEqual((await levels()).slice(0, 3), [
    [false, 0, 0],
    [true, 1, 0],
    [true, 0.8, 1],
  ]);
  await together(2);
  assert.equal(await e("window.broke"), undefined);
  await e("rate=1;0");

  // The next day: the plan is still there by name.
  await prepare("empty(0,2,3);on(1,0,48000)", "plans-1");
  assert.equal(await now(), "1 saved transition");
  await click(plan);
  await until("!!" + q(".askSaved"));
  const saved = ".askSaved [data-id=assistant-transition-start]";
  assert.equal(await e(q(saved) + ".textContent"), "Replace and start");
  await shot("saved");
  await everySize("saved", [saved, "[data-id=assistant-transition-remove]"]);
  await click("[data-id=assistant-transition-remove]");
  await says("No saved transitions");
  await click("[data-id=assistant-transition-restore]");
  await says("1 saved transition");
  ({ result } = await ask("what do I have", transition({ action: "list" })));
  assert.deepEqual(
    result.plans.map((p) => [p.name, p.decks.length, p.decks[2].track]),
    [["Rainy triple", 3, "Plan Charlie / Artist 8"]],
  );
  // Another track is on deck 2, so it takes a yes.
  ({ log, result } = await ask(
    "start the rainy one",
    transition({ action: "start", name: "rainy TRIPLE" }),
  ));
  assert.deepEqual(log, []);
  assert.match(result.error, /another track on deck 2.*replace:true/);
  ({ log, result } = await ask(
    "yes replace it",
    transition({ action: "start", name: "Rainy triple", replace: true }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.deepEqual(log.slice(0, 4), ["unload2", "load1", "load2", "load3"]);
  await together(2);
  // Stop before the third deck comes in. The music goes on as it is.
  await click(stop);
  await until('mixer.state==="cancelled"');
  await until("!" + q(stop));
  const held = await levels();
  await e("rate=8;0");
  await delay(1800);
  assert.deepEqual(await levels(), held);
  assert.deepEqual(
    held.map((l) => l[0]),
    [true, true, false, false],
  );
  await e("rate=1;0");

  // Bring a deck in under one that is playing, 26 bars before its drop.
  const join = () => ({
    decks: [
      { deck: 1, leave: 8 },
      { deck: 2, track: ref["Plan Bravo"] },
    ],
    moves: [
      move(2, "fader", 1, -8, 8),
      move(1, "low", 0, 0),
      move(1, "fader", 0, 0, 8),
    ],
  });
  const live =
    "empty(1,2,3);on(0,10,1234+6*240*48000/174);decks[0].playing=true;decks[0].pitch=-1";
  await prepare(live);
  ({ log, result } = await ask(
    "bring in bravo",
    transition({ action: "start", ...join() }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.equal(log[0], "load2");
  assert.match(log[1], /^pitch2\+fader2\+seek2$/);
  assert.equal(log[2], "plan /2/3");
  assert.equal(result.decks[1].entersAtBar, -16);
  assert.match(await now(), /deck 2 in at −16$/);
  // An edit while it runs keeps the start and the stop.
  ({ log, result } = await ask(
    "dip the mids after the drop",
    `tool("schedule",${JSON.stringify({
      action: "add",
      moves: [{ deck: 1, control: "mid", to: 0.5, afterBars: 27, bars: 1 }],
    })})`,
  ));
  assert.equal(result.error, undefined, result.error);
  assert.deepEqual(log, ["plan /2/4"]);
  assert.equal(result.cues.length, 2);
  await click(plan);
  assert.match(await e(q(".askEvents") + ".innerText"), /mid to 0\.5/);
  await e("rate=8;0");
  await says("bass to 0");
  await e("rate=1;0");
  await together(2);
  // The DJ takes the fader of a deck in the plan. Everything stays put.
  await e("touch(1,'fader',0.77);0");
  await says("Transition stopped.");
  assert.deepEqual((await levels())[1], [true, 0.77, 1]);
  await shot("takeover");
  assert.equal(await e("window.broke"), undefined);

  // A track that won't load: the old one comes back and nothing starts.
  await prepare("empty(0,2,3);on(1,0,48000)");
  const before = await e("snap.view.board.decks[1].id");
  await e('fail="load3";0');
  ({ result } = await ask(
    "start it",
    transition({ action: "start", ...triple(), replace: true }),
  ));
  assert.match(
    result.error,
    /did not load.*previous tracks are back on deck 2/,
  );
  assert.equal(await e("snap.view.board.decks[1].id"), before);
  assert.equal(await e("snap.view.board.decks.some(d=>d.playing)"), false);
  assert.equal(await e("plans.length"), 0);
  assert.match(await now(), /did not load/);
  await shot("failed-load");

  // On decks that were empty, the failure names what is there now.
  await prepare("empty(0,1,2,3)");
  await e('fail="load3";0');
  ({ result } = await ask(
    "start it",
    transition({ action: "start", ...triple() }),
  ));
  assert.match(
    result.error,
    /^Plan Charlie.*did not load\. Deck 1: Plan Alpha.*, paused\. Deck 2: Plan Bravo.*, paused\. Deck 3: Plan Charlie.*, not loaded\.$/,
  );

  // Start shows itself at once. Stop then ends it, and Dismiss is not offered.
  const dismiss = "[aria-label='Dismiss the transition']";
  const quiet = async () =>
    assert.deepEqual(
      await e(
        "[plans.length,snap.view.board.decks.filter(d=>d.playing).length]",
      ),
      [0, 0],
    );
  const ready = async () => {
    await prepare("empty(0,2,3);on(1,0,48000)");
    await ask("plan it", transition({ action: "plan", ...triple() }));
    await until(q(play) + '.textContent==="Replace and start"');
    return e("log.length=0;snap.view.board.decks[1].id");
  };
  await ready();
  await e('hold="analysis";0');
  await click(play);
  await until("holding()===3");
  assert.equal(await now(), "Starting…");
  assert.equal(await e(`!!${q(stop)}&&!${q(dismiss)}&&!${q(play)}`), true);
  await shot("starting");
  await click(stop);
  await e("release()");
  await says("The start was stopped");
  assert.deepEqual(await e("log.slice()"), []);
  await quiet();

  // The DJ plays the track that was to be replaced, while Ask reads the files.
  let kept = await ready();
  await e('hold="analysis";0');
  await click(play);
  await until("holding()===3");
  await e("Object.assign(snap.view.board.decks[1],{playing:true,starts:1});0");
  await delay(150);
  await e("release()");
  await says("Deck 2 changed before the start. You have control.");
  assert.deepEqual(await e("log.slice()"), []);
  assert.deepEqual(
    await e("[snap.view.board.decks[1].id,snap.view.board.decks[1].playing]"),
    [kept, true],
  );

  // Stop while the eject is on its way. The old track comes back.
  kept = await ready();
  await e('hold="unload";lag=200;0');
  await click(play);
  await until("holding()===1");
  await click(stop);
  await e("release()");
  await says("The start was stopped");
  await until(
    `snap.view.board.decks[1].id===${JSON.stringify(kept)}&&log.length>1`,
  );
  assert.deepEqual(await e("log.slice()"), ["unload2", "load2"]);
  await quiet();

  // Music that starts on another deck while the tracks load.
  await prepare("empty(0,1,2);on(3,13,48000)");
  await e('hold="load";0');
  await send(
    "go",
    `${find},${transition({ action: "start", ...triple() })}${end}`,
  );
  await until("holding()===1");
  await e("Object.assign(snap.view.board.decks[3],{playing:true,starts:1});0");
  await delay(150);
  await e("release()");
  assert.match(
    (await answered()).error,
    /Music is playing on deck 4\..*Deck 1: Plan Alpha.*, paused\./,
  );
  assert.equal(await e("plans.length"), 0);

  // The drop is only in the analysis. Rows and decks don't show it yet.
  await prepare("empty(0,1,2,3)", undefined, "&bare");
  ({ log, result } = await ask(
    "triple now",
    transition({ action: "start", ...triple() }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.equal(log.at(-1), "plan 12/2/5");

  // The desk corrects the grid of deck 2 as it loads. The plan uses the new one.
  await prepare("empty(0,1,2,3)", undefined, "&bare&imported");
  ({ log, result } = await ask(
    "triple now",
    transition({ action: "start", ...triple() }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.equal(log.filter((l) => l.startsWith("plan")).length, 1);
  assert.equal(await e("snap.view.board.decks[1].marks.grid"), 4234);
  await e("rate=6;0");
  await until("snap.view.board.decks[2].playing");
  await together(3);
  assert.equal(await e("mixer.state"), "running");

  // The DJ has just loaded deck 2 and its grid is still being checked.
  await prepare(
    'hold="measure2";empty(2,3);on(0,10,1234+6*240*48000/174);on(1,11,0);decks[0].playing=true;decks[1].starts=0',
    undefined,
    "&bare&imported",
  );
  await ask("plan it", transition({ action: "plan", ...join() }));
  await click(play);
  await until("holding()>0");
  await delay(600);
  assert.equal(await now(), "Starting…");
  assert.equal(await e("plans.length"), 0);
  await e("release()");
  await says("deck 2 in at −16");
  assert.equal(await e("snap.view.board.decks[1].marks.grid"), 4234);
  await e("rate=6;0");
  await together(2);
  assert.equal(await e("mixer.state"), "running");
  assert.equal(await e("plans.length"), 1);

  // The desk checks deck 2 once more while it is cued.
  await prepare(
    "empty(1,2,3);on(0,10,1234+6*240*48000/174);decks[0].playing=true",
    undefined,
    "&bare&imported",
  );
  await ask("plan it", transition({ action: "plan", ...join() }));
  await e('hold="pitch";0');
  await click(play);
  await until("holding()===1");
  await e(
    'hold="measure2";{const {id,rev}=snap.view.board.decks[1];__TAURI_INTERNALS__.invoke("request",{req:{cmd:"edit",automatic:true,side:1,id,rev,marks:{grid:5234}}})};0',
  );
  await until("holding()===2");
  await e('release("pitch")');
  await delay(600);
  assert.equal(await now(), "Starting…");
  assert.equal(await e("plans.length"), 0);
  await e("release()");
  await says("deck 2 in at −16");
  await e("rate=6;0");
  await together(2);
  assert.equal(await e("mixer.state"), "running");

  // Fresh decks follow a paused one at another tempo. They get their own back.
  for (const bpm of [170, 128]) {
    await prepare(
      `empty(0,1,2);on(3,0,48000);decks[3].marks={...decks[3].marks,bpm:${bpm}};synced=true;lead=3`,
    );
    const two = triple();
    two.decks = two.decks.slice(0, 2);
    two.moves = two.moves.slice(0, 3);
    ({ log, result } = await ask(
      "double now",
      transition({ action: "start", ...two }),
    ));
    assert.equal(result.error, undefined, result.error);
    assert.equal(result.bpm, 174);
    assert.equal(
      log[2],
      "sync1+reset_pitch1+seek1+sync2+reset_pitch2+pitch2+low2+seek2",
    );
    await together(2);
  }

  // Two plans: `start` alone means the last one, the button the one it shows.
  await prepare("empty(0,2,3);on(1,0,48000)");
  const double = (one, two) => ({
    decks: [
      { deck: 1, track: ref[one] },
      { deck: 2, track: ref[two], low: 0 },
    ],
    moves: [move(1, "low", 0, 0), move(2, "low", 1, 0)],
  });
  await ask(
    "save one",
    [
      transition({ action: "plan", ...double("Plan Charlie", "Plan Delta") }),
      transition({ action: "save", name: "Later" }),
    ].join(","),
  );
  await ask("plan it", transition({ action: "plan", ...triple() }));
  ({ result } = await ask(
    "now these",
    transition({ action: "start", ...double("Plan Delta", "Plan Bravo") }),
  ));
  assert.match(result.error, /add replace:true/);
  assert.match(await now(), /^Transition ready · 3 decks/);
  ({ result } = await ask(
    "yes",
    transition({ action: "start", replace: true }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.deepEqual(
    result.decks.map((d) => d.track.split(" / ")[0]),
    ["Plan Delta", "Plan Bravo"],
  );
  await click(stop);
  await until("!" + q(stop));
  // A saved plan leaves the one that waits alone.
  await e("snap.view.board.decks.forEach(d=>{d.playing=false});0");
  await delay(150);
  ({ result } = await ask(
    "the saved one",
    transition({ action: "start", name: "Later", replace: true }),
  ));
  assert.equal(result.error, undefined, result.error);
  await click(stop);
  await says("Transition ready · 3 decks");
  await click(dismiss);
  await ask("plan it", transition({ action: "plan", ...triple() }));
  await click(dismiss);
  ({ result } = await ask("start", transition({ action: "start" })));
  assert.match(result.error, /There is no plan yet/);

  // The desk changed after the plan was made. The button asks again.
  await prepare("empty(0,1,2,3)");
  await ask("plan it", transition({ action: "plan", ...triple() }));
  await e(
    "Object.assign(snap.view.board.decks[1],{id:songs[0].id,marks:songs[0].marks,length:14400000,rev:9});snap.token++;0",
  );
  await delay(150);
  await click(play);
  await says("There is another track on deck 2. Press Replace and start");
  await until(q(play) + '.textContent==="Replace and start"');
  assert.deepEqual(await e("log.slice()"), []);
  await shot("replace-first");
  // The reason also shows while Live watches the decks.
  await click("[data-id=assistant-live]");
  await says("Watching the decks");
  await e("snap.view.board.master=0;snap.token++;0");
  await delay(150);
  await click(play);
  await says("master level on deck 1");
  await e("snap.view.board.master=0.8;snap.token++;0");
  await click(stop);
  await until("!" + q(stop));
  await delay(150);
  // Stop while the tracks load. Nothing is planned, nothing starts.
  await e('fail="hold3";0');
  await click(play);
  await until('log.includes("load3")');
  assert.equal(await now(), "Starting…");
  await click(stop);
  await until("!" + q(stop));
  await delay(400);
  assert.equal(await e("plans.length"), 0);
  assert.equal(await e("snap.view.board.decks.some(d=>d.playing)"), false);
  assert.match(await now(), /^The start was stopped/);

  // The DJ turns an EQ or stops the music while the deck that joins it loads.
  for (const change of ["high=0.8", "playing=false"]) {
    await prepare(live);
    await e('hold="load";0');
    await send(
      "bring in bravo",
      `${find},${transition({ action: "start", ...join() })}${end}`,
    );
    await until("holding()===1");
    await e(`snap.view.board.decks[0].${change};0`);
    await delay(150);
    await e("release()");
    assert.match(
      (await answered()).error,
      /^Deck 1 changed before the start\..*Deck 2: Plan Bravo.*, paused\.$/,
    );
    assert.equal(await e("plans.length"), 0);
  }
  await quiet();

  // The same between the click on Start and the end of the reading.
  await prepare(live);
  await ask("plan it", transition({ action: "plan", ...join() }));
  await e('hold="analysis";0');
  await click(play);
  await until("holding()===1");
  await e("snap.view.board.decks[0].high=0.8;0");
  await delay(150);
  await e("release()");
  await says("Deck 1 changed before the start. You have control.");

  // The music stopped after the plan was made. Deck 2 still fades in from 0.
  await prepare(live);
  await ask("plan it", transition({ action: "plan", ...join() }));
  await e("snap.view.board.decks[0].playing=false;0");
  await delay(150);
  await click(play);
  await together(2);
  assert.equal((await levels())[1][1], 0);
  const [rise] = await e(
    'plans[0].steps.filter(s=>s.deck.side===1&&s.control==="fader")',
  );
  assert.deepEqual([rise.from, rise.to], [0, 1]);

  // A hand on a level of deck 2 after it was set, up to the last moment.
  for (const [kind, error] of [
    ["measure2", /^Deck 2 changed before the start\. You have control\./],
    ["sheet", /^The desk refused the plan\./],
  ]) {
    await prepare(live, undefined, "&bare");
    await ask("plan it", transition({ action: "plan", ...join() }));
    await e('hold="pitch";0');
    await click(play);
    await until("holding()===1");
    await e(`hold="${kind}";0`);
    if (kind === "measure2") {
      await e(
        "{const d=snap.view.board.decks[1];d.marks={...d.marks,grid:1237};}snap.token++;0",
      );
      await until("holding()===2");
    }
    await e(`release("pitch","${kind}")`);
    await delay(300);
    assert.equal(await e("holding()"), 1);
    await e("snap.view.board.decks[1].low=0.4;0");
    await delay(150);
    await e("release()");
    await until(`/${error.source}/.test(${q(line)}?.textContent)`);
    assert.equal(await e("plans.length"), 0);
  }

  // A start that was refused keeps its fade when the music stops meanwhile.
  await prepare(live + ";on(1,0,48000)");
  ({ result } = await ask(
    "bring in bravo",
    transition({ action: "start", ...join() }),
  ));
  assert.match(result.error, /add replace:true/);
  await e("snap.view.board.decks[0].playing=false;0");
  await delay(150);
  ({ result } = await ask(
    "yes",
    transition({ action: "start", replace: true }),
  ));
  assert.equal(result.error, undefined, result.error);
  await together(2);
  assert.equal((await levels())[1][1], 0);

  // Drops that don't meet on a beat: Tempo Sync would move the playing deck.
  await prepare(
    live + ";Object.assign(decks[0],{sync:true,leader:0,pitch:0})",
    undefined,
    "&offbeat",
  );
  ({ log, result } = await ask(
    "bring in bravo",
    transition({ action: "start", ...join() }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.match(log[1], /^sync1\+/);
  assert.equal(result.tempoSyncTurnedOff, "deck 1");

  // Stop in the chat while an edit is on its way ends the transition.
  await e('hold="plan";0');
  await send(
    "dip the mids",
    `tool("schedule",${JSON.stringify({
      action: "add",
      moves: [{ deck: 1, control: "mid", to: 0.5, afterBars: 27, bars: 1 }],
    })})${end}`,
  );
  await until("holding()===1");
  await click(".askStatus button");
  await e("release()");
  await says("Transition stopped. Check the decks.");
  assert.equal(await e("!!" + q(stop)), false);
  assert.equal(await e("mixer.state"), "cancelled");
  ({ result } = await ask("what runs", 'tool("live",{action:"status"})'));
  assert.equal(result.transition, undefined);

  // Music outside the plan, and a playing track it would replace.
  await prepare("empty(0,1,2);on(3,13,48000);decks[3].playing=true");
  ({ log, result } = await ask(
    "start it",
    transition({ action: "start", ...triple() }),
  ));
  assert.match(result.error, /playing on deck 4\. Add it to the plan/);
  assert.deepEqual(log, []);
  await e("snap.view.board.decks[0].playing=0;0");
  ({ log, result } = await ask(
    "use deck 4",
    transition({
      action: "start",
      decks: [{ deck: 4, track: ref["Plan Alpha"] }, triple().decks[1]],
      replace: true,
    }),
  ));
  assert.match(result.error, /never replaces it/);
  assert.deepEqual(log, []);

  // Until the DJ agrees, the EQ of the playing deck is still theirs to turn.
  await prepare(live);
  await choose("ask");
  await send(
    "bring in bravo",
    `${find},${transition({ action: "start", ...join() })}${end}`,
  );
  await until("!!" + q(confirm));
  await e("snap.view.board.decks[0].high=0.8;0");
  await delay(150);
  await click(confirm);
  ({ error: result } = await answered());
  assert.equal(result, undefined, result);
  assert.equal(await e("plans.length"), 1);

  // Asking first shows the decks, and Cancel leaves them alone.
  await prepare("empty(0,2,3);on(1,0,48000)");
  await choose("ask");
  await send(
    "triple",
    `${find},${transition({ action: "start", ...triple(), replace: true })}${end}`,
  );
  await until("!!" + q(confirm));
  assert.match(
    await e(q(".askConfirm") + ".innerText"),
    /Plan Bravo.*starts at bar −16 · replaces [\s\S]*24 bars at 174 BPM/,
  );
  await shot("approval");
  await click(".askConfirm button");
  await done("Cancelled");
  assert.equal(await e("writes.length"), 0);
  // Off still plans, but nothing can start.
  await choose("off");
  ({ result } = await ask(
    "plan it",
    transition({ action: "plan", ...triple() }),
  ));
  assert.equal(result.error, undefined, result.error);
  assert.equal(await e(q(play) + ".disabled"), true);
  ({ result } = await ask("go", transition({ action: "start" })));
  assert.match(result.error, /control is off/);
  console.log(
    "Plans, a triple, a join, edits, Stop, takeover, failed loads, changes during a start and saved transitions passed.",
  );
} catch (error) {
  console.log(
    await e(
      '[window.broke,window.mixer,window.log,window.asked?.at(-1)?.context?.results?.at(-1)?.result,ahead(),document.querySelector(".askPanel")?.innerText.slice(0,430)]',
    ).catch(String),
  );
  console.log(edge.logs.slice(-5));
  await shot("assistant-transition-failure").catch(() => {});
  throw error;
} finally {
  await dispose();
}
