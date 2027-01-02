// Hold an update check, library, usage choice or transfer separately.
// Advance the half-hour timer without waiting or changing the system clock.
export const updates = `if(ask.has("update")){
  const up=window.up={current:{app:ask.get("current")??"0.8.0"},configured:true,isolated:false,policy:ask.has("off")?"off":ask.has("notify")?"notify":"auto",update:null,pending:false,checked:false,busy:false,progress:null,deferred:false,downloaded:false};
  const interval=30*60e3, later=window.setTimeout.bind(window),now=Date.now;
  let offset=0,tick;
  Date.now=()=>now()+offset;
  window.setTimeout=(fn,ms,...args)=>{
    if(ms>=interval-5000&&ms<=interval)tick=fn;
    return later(fn,ms,...args);
  };
  window.advance=(focus=false)=>{offset+=interval; if(focus)window.dispatchEvent(new Event("focus"));else tick()};
  const bridge=window.__TAURI_INTERNALS__,original=bridge.invoke;
  const held=ask.has("holdLibrary")&&new Promise(r=>window.finishLibrary=r);
  bridge.invoke=async(cmd,a)=>{
    if(a?.req?.cmd==="broadcast"&&a.req.action==="status"&&ask.has("stream")){
      if(ask.has("holdStream")&&!window.finishStreamCheck)await new Promise(r=>window.finishStreamCheck=r);
      return window.streamEnded?null:{transport:{state:"live"}};
    }
    if(cmd==="waveform")return new Uint8Array(45000*4).fill(60).buffer;
    if(ask.has("holdUsage")&&a?.req?.cmd==="selecta_analytics")return new Promise(r=>window.finishUsage=()=>r(true));
    if(held&&a?.req?.cmd==="library")await held;
    return original(cmd,a);
  };
  if(ask.has("recording")){
    snap.record=[48000,true,true,false,0];
    snap.recordings={...snap.recordings,active:"take-1",automatic:ask.has("automatic")};
  }
  if(ask.has("inroom"))joinRoom();
  const actions=window.updateCalls=[];
  const report=()=>{
    up.update={build:{app:ask.get("newer")??"0.8.1"},compatible:!ask.has("different"),digest:"d",notes:ask.get("summary")??"",bytes:2e8};
    if(ask.has("ready"))up.downloaded=up.pending=true;
    up.checked=true;up.deferred=up.policy==="auto"&&!up.downloaded;
    return {...up}
  };
  const transfer=(manual)=>new Promise((yes,no)=>{up.busy=true;up.deferred=false;up.progress=+ask.get("update");
    const end=()=>{up.busy=false;up.progress=null;up.step=null};
    up.step="download";
    window.step=(name)=>{up.step=name;up.progress=100};
    window.cancelTransfer=()=>{const keep=up.step!=="download";end();up.downloaded=keep;no("Update canceled")};
    window.pauseUpdate=()=>{end();up.deferred=true;yes({...up})};
    window.finish=()=>{end();up.downloaded=true;up.pending=manual||up.update.compatible;yes({...up})};
    window.fail=(why="Download failed: The update package is unavailable")=>{end();no(why)}});
  window.updates=(req)=>{
    const a=req.action;
    actions.push(a);
    if(a==="startup"&&up.policy!=="off"&&!up.pending){
      if(actions.filter(x=>x==="startup").length===1){
        if(ask.has("offline"))throw "Offline";
        if(ask.has("later"))return {...up,checked:true};
        if(ask.has("hold"))return new Promise(yes=>window.reveal=()=>yes(report()));
      }
      return report();
    }
    if(a==="check"&&up.policy==="off")return report();
    if(a==="download"&&up.deferred)return window.roomOpens?{...up}:transfer(false);
    if(a==="prepare"){
      if(req.digest!==up.update.digest)throw "Wrong release";
      if(snap.record&&!req.duringSession)throw "Recording in progress";
      if(up.downloaded)up.pending=true;
      else return transfer(true);
    }
    if(a==="cancel"&&up.busy)window.cancelTransfer();
    if(a==="restart"){
      if(ask.has("stream")&&!window.streamEnded)throw "Stop the stream first.";
      if(window.refuseRestart)throw refuseRestart;
      if(req.digest!==up.update.digest)throw "Wrong release";
      window.restarted=true;
    }
    return {...up}}}`;
