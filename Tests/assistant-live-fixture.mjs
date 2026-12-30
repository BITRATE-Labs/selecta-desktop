import { scene } from "./assistant-fixture.mjs";

// The desk's source clock and request bridge, without audio output or a
// network connection. One interval drives the clock independently of Ask.
// Tests can hold a provider response while the mixer continues to advance.
export const liveScene =
  scene +
  `
{
  const api=window.__TAURI_INTERNALS__,original=api.invoke;
  const decks=snap.view.board.decks;
  snap.view.board.cross=0;
  const hz=48000;
  const realInterval=window.setInterval.bind(window);
  window.setInterval=(fn,ms,...args)=>realInterval(fn,ms===500 ? 30 : ms,...args);
  const state=window.sim={
    rate:0, status:{state:"idle",revision:0,finished:0,total:0},
    plans:[],votes:[],trace:[],peak:0,busy:0,gaps:0,errors:[],held:false,
    start:undefined,end:undefined,deadline:0,
  };
  function stop(reason) {
    state.status={...state.status,state:reason,revision:state.status.revision+1};
  }
  state.takeover=()=>stop("takeover");
  state.manualPlay=index=>{
    const d=decks[0],song=songs[index];
    Object.assign(d,{id:song.id,rev:d.rev+1,marks:song.marks,pos:0,
      length:300*hz,playing:true,starts:(d.starts??0)+1,fader:1});
    snap.token++;
  };
  const close=(a,b)=>Math.abs(a-b)<0.001;
  function check(t){
    const d=decks[t.side];
    if(!d||d.id!==t.id||d.rev!==t.rev||(t.starts!=null && d.starts!==t.starts))throw Error("Mismatched deck");
    return d;
  }
  function move(action) {
    const d=check(action);
    if(d.playing!==action.expected_playing)throw Error("Wrong playback state");
    const op=action.op;
    if(op==="unload"){
      if(d.playing||d.fader!==0)throw Error("Never replace a live deck");
      Object.assign(d,{id:blank,rev:d.rev+1,starts:0,length:0,pos:0,pitch:0});
    } else if(op==="play"){
      state.start??=snap.view.at;d.playing=true;d.starts++;
    } else if(op==="pause")d.playing=false;
    else if(op==="align_point"){
      const point=action.align;
      const src=check({...point,side:point.leader});
      const remaining=(point.at-src.pos)/(1+src.pitch/100);
      const pos=action.value-remaining*(1+d.pitch/100);
      if(pos<0 || remaining<0 || !src.playing || d.fader!==0 || d.playing)throw Error("Unsafe alignment");
      if(!action.expected_mix.every((v,i)=>close(v,[src.fader,src.low,d.fader,d.low][i])))throw Error("Mix moved");
      state.trace.push({at:snap.view.at,lead:remaining/hz,pos:pos/hz,id:d.id});
      d.pos=pos;d.playing=true;d.starts++;
    } else if(op==="seek")d.pos=action.value;
    else if(["low","mid","high","fader","pitch","trim"].includes(op))d[op]=action.value;
    else throw Error("Unexpected operation");
  }
  state.advance=seconds=>{
    const n=Math.round(seconds*hz);
    snap.view.at+=n;
    for(const d of decks)if(d.playing){
      d.pos+=n*(1+d.pitch/100);
      if(d.pos>=d.length){d.playing=false;state.errors.push("Deck ran out");}
    }
    if(state.status.state==="running"){
      if(snap.view.at>state.deadline)stop("expired");
      else{
        const plan=state.plans.at(-1);
        const source=check(plan.reference);
        let finished=0;
        for(const s of [...plan.steps].sort((a,b)=>a.start-b.start)){
          const d=check(s.deck);
          if(source.pos>=s.start){
            const p=Math.min(1,(source.pos-s.start)/(s.end-s.start));
            d[s.control]=p===1?s.to:s.from+(s.to-s.from)*p;
            if(p===1)finished++;
          }
        }
        state.status.finished=finished;
        if(finished===plan.steps.length){
          state.status.state="finished";
          if(plan.steps.length===1 && plan.steps[0].control==="fader" && plan.steps[0].to===0)
            state.end=snap.view.at-(source.pos-plan.steps[0].end)/(1+source.pitch/100);
        }
      }
    }
    if(state.start!=null && state.end==null && !decks.some(d=>d.playing&&d.fader>0))state.gaps++;
    snap.token++;
  };
  realInterval(()=>{if(state.rate)state.advance(state.rate);},32);
  api.invoke=async(cmd,a)=>{
    if(cmd!=="request")return original(cmd,a);
    const r=a.req;
    try{
      if(r.cmd==="selecta"){
        if(r.op==="assistant_moves"){
          if(r.revision!=null && r.revision!==state.status.revision)throw Error("Stale move");
          if(!r.approved)throw Error("Unapproved action");
          writes.push(r);
          r.actions.forEach(move);
          snap.token++;
          return {ok:true};
        }
        if(r.op==="assistant_clock"){
          if(r.action==="cancel"){
            if(state.failStop)return {state:"unknown"};
            stop("cancelled");
          }
          if(r.renew===state.status.revision)state.deadline=snap.view.at+12*hz;
          return {...state.status};
        }
        if(r.op==="assistant_plan"){
          if(state.holdPlan)await new Promise(resolve=>state.submit=resolve);
          if(!r.approved||r.revision!==state.status.revision)throw Error("Stale plan");
          const d=check(r.reference);
          if(!d.playing)throw Error("Clock paused");
          for(const s of r.steps){
            check(s.deck);
            if(s.start<d.pos && !state.plans.at(-1)?.steps.some(p=>JSON.stringify(p)===JSON.stringify(s)))throw Error("Missed move");
          }
          state.plans.push(r);
          state.status={state:"running",revision:r.revision+1,finished:0,total:r.steps.length};
          state.deadline=snap.view.at+12*hz;
          return {...state.status};
        }
        if(r.op==="assistant_step"&&JSON.parse(r.context).tools?.live_pick){
          if(r.clips.length||r.approved)throw Error("Unexpected audio");
          const body=JSON.parse(r.context);
          state.votes.push(body);
          state.busy++;
          state.peak=Math.max(state.peak,state.busy);
          try{
            if(state.held)await new Promise(resolve=>state.release=resolve);
            if(state.missNext){state.missNext=false;return null;}
            const choice=body.choices[1]??body.choices[0];
            if(!choice)throw Error("No candidate");
            return tool("live_pick",{track:choice.id,why:"Matched tempo",bars:8,transition:"bass_swap"});
          }finally{state.busy--;}
        }
      }
      const result=await original(cmd,a);
      if(r.cmd==="control"&&r.change?.op==="select"){
        const d=decks[r.change.side];
        Object.assign(d,{starts:0,pitch:0,playing:false,low:1,mid:1,high:1});
        if(state.short){state.short--;d.length=hz*8;}
        state.trace.push({load:r.change.id,side:r.change.side,at:snap.view.at});
      }
      return result;
    }catch(e){state.errors.push(String(e));throw e;}
  };
}
`;
