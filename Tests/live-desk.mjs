// The fake desk with the delays of the real one: every answer takes a moment,
// a press is planned before it sounds, and a room's sound comes later still.
// A page can change window.desk between presses.
import { mock } from "./fake-desk.mjs";

export const live =
  mock +
  `
{
  const plain=__TAURI_INTERNALS__.invoke;
  const after=(ms)=>new Promise(done=>setTimeout(done,ms));
  const shared=ask.has("room");
  // decode: from the choice of a file to a deck that can play it. art: a cover.
  // answer: each request. trip: to the room's clock and back. lead: from there
  // to the sound. wait: for the beat of another deck. refuse: "now" or "later".
  const desk=window.desk={answer:2,trip:shared?25:0,lead:shared?105:6,decode:450,art:15,wait:0,refuse:"",log:[],reads:0};
  snap.room.online=true;
  if(shared)joinRoom();
  const decks=snap.view.board.decks;
  decks.forEach(d=>d.owner=shared?"dj-1":"solo");
  const planned=new Map(),stops=new Map(),timers=new Map();
  // Tracks whose sound is in memory.
  const loaded=desk.loaded=new Set(decks.map(d=>d.id));
  const picture="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path fill="#7a4fd0" d="M0 0h9v9H0z"/></svg>');
  let last=performance.now();
  // The mixer goes on by whole blocks, so a stop is up to one of them late.
  let at=0;
  const advance=()=>{const blocks=Math.floor((performance.now()-last)/10);decks.forEach((d,i)=>{if(d.playing)d.pos+=Math.max(0,Math.min(blocks*480,(stops.get(i)??Infinity)-at))});last+=blocks*10;at+=blocks*480;};
  const land=(side,playing)=>{advance();if(stops.has(side))decks[side].pos+=Math.max(0,stops.get(side)-at);planned.delete(side);stops.delete(side);timers.delete(side);const d=decks[side];if(playing&&!d.playing)d.starts++;d.playing=playing;snap.token++;};
  const press=async({side,op})=>{
    const playing=op==="play",token={};timers.set(side,token);
    const current=()=>timers.get(side)===token;
    await after(desk.trip);
    if(desk.refuse==="later"){if(current())timers.delete(side);snap.room={...snap.room,notice:snap.room.notice+1,message:"Refused"};return;}
    // The room does not say that it waits for a beat. A desk alone knows.
    if(shared)await after(desk.wait);
    // A press on a loading track waits for it.
    const soon=performance.now()+2000;
    while(!decks[side].length&&current()){if(performance.now()>soon){timers.delete(side);return;}await after(5);}
    if(!current())return;
    planned.set(side,playing);
    if(shared&&!playing){advance();stops.set(side,at+desk.lead*48);}
    await after(desk.lead+(shared?0:desk.wait));
    if(current())land(side,playing);
  };
  // A controller changes the desk without the window. It only hears of it.
  desk.controller=(side)=>{const playing=!decks[side].playing;void press({side,op:playing?"play":"pause"});tell(side,playing);};
  // The desk says so when a pad asks for a start or a place ends one.
  const tell=(side,playing)=>dispatchEvent(new CustomEvent("desk-press",{detail:{sides:[side],playing}}));
  desk.cut=(side)=>{timers.delete(side);land(side,false);};
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const req=a?.req;
    if(cmd==="transport_view"){
      desk.reads++;
      await after(1);advance();
      const levels=structuredClone(snap.view.levels);
      decks.forEach((d,i)=>{if(d.playing){levels.pre_fader[i]=levels.pre_rms[i]=.5;levels.master=.5;}});
      return {at,load:[7,13],levels,decks:decks.map((d,i)=>({id:d.id,rev:d.rev,pos:d.pos,speed:d.playing?1:0,remaining:0,stops:stops.has(i)?Math.max(0,stops.get(i)-at):undefined,loop_in:0,loop_out:0,starts:d.starts}))};
    }
    if(req?.cmd==="control"&&["play","pause"].includes(req.change.op)){
      desk.log.push(req.change);
      await after(desk.answer);
      if(desk.refuse==="now")throw "Refused";
      void press(req.change);
      return null;
    }
    if(req?.cmd==="control"&&req.change.op==="select"){
      snap.room.loading_error[req.change.side]=null;
      const {side,id:to}=req.change,song=songs.find(t=>t.id===to);
      desk.log.push(req.change);
      await after(desk.answer);
      if(desk.refuse==="now")throw "Refused";
      const d=Object.assign(decks[side],{id:to,rev:decks[side].rev+1,length:0,pos:0,playing:false,starts:0,marks:song.marks});
      const rev=d.rev,ready=()=>{if(d.rev!==rev)return;if(desk.refuse==="later"){snap.room.loading_error[side]=[to,rev,"Unreadable file"];snap.token++;return;}d.length=48000*300;d.pos=d.marks.cue;loaded.add(to);snap.token++;};
      if(loaded.has(to))ready();else setTimeout(ready,desk.decode);
      snap.token++;
      return null;
    }
    if(req?.cmd==="pad"&&req.bank==="hot"){
      desk.log.push({op:"pad",...req});
      await after(desk.answer);
      void press({side:req.side,op:"play"});tell(req.side,true);
      return null;
    }
    if(req?.cmd==="control"&&req.change.op==="seek"){
      desk.log.push(req.change);
      await after(desk.answer);
      if(timers.delete(req.change.side))tell(req.change.side,false);
      advance();decks[req.change.side].pos=req.change.value;snap.token++;
      return null;
    }
    // The picture of a track is measured from its sound.
    if(cmd==="waveform"){
      while(a.id!==id(0)&&!loaded.has(a.id)&&decks.some(d=>d.id===a.id&&!d.length))await after(5);
      await after(15);
      return plain(cmd,a);
    }
    if(req?.cmd==="cover"){await after(desk.art);return picture;}
    if(req?.cmd==="stop_all"){
      desk.log.push({op:"stop",...req});
      await after(desk.answer+desk.trip);
      if(shared&&req.decks.some(([side])=>decks[side].playing))for(const [side] of req.decks)void press({side,op:"pause"},0);
      else for(const [side] of req.decks)desk.cut(side);
      return null;
    }
    if(req?.cmd==="snapshot"){
      await after(desk.answer);advance();
      const now=await plain(cmd,a);
      if(planned.size){now.plan=structuredClone(now.view.board);for(const [side,playing] of planned)now.plan.decks[side].playing=playing;}
      return now;
    }
    return plain(cmd,a);
  };
  // Where the scrolling waveform of the first deck was drawn, frame by frame:
  // [time, position in ms], from the renderer's own trace.
  let waves,traced;
  window.Worker=class extends Worker{
    constructor(url,options){
      super(url,options);
      if(options?.name!=="Waveforms")return;
      waves=this;
      this.addEventListener("message",({data})=>{if(data.trace){traced?.(data.trace.map(([t,,p])=>[t-performance.timeOrigin,p/48]).filter(r=>r[1]>=0));traced=undefined;}});
    }
  };
  desk.traceWaves=()=>waves.postMessage({op:"trace",enabled:true});
  desk.drawnWaves=()=>new Promise(done=>{traced=done;waves.postMessage({op:"trace",enabled:false});});
}
`;
