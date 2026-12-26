// Three voice calls in one browser page: two of this build and one of stock
// Selecta 0.7.12. Synthetic only. No hardware capture, external signaling, or
// audible output.
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
const dir = mkdtempSync(join(tmpdir(), "selecta-voice-"));
writeFileSync(
  join(dir, "index.html"),
  "<!doctype html><title>Voice test</title>",
);
const release = "259c6a1"; // Release Selecta 0.7.12
const old = join(dir, "stock");
mkdirSync(old);
for (const name of ["voice-call", "voice-peer", "voice-policy"])
  writeFileSync(
    join(old, name + ".ts"),
    execFileSync("git", [
      "-c",
      "safe.directory=*",
      "show",
      `${release}:src/${name}.ts`,
    ]),
  );
const local = (role) => ({
  name: "local-mail",
  setup(b) {
    b.onResolve({ filter: /^\.\/api$/ }, () => ({
      path: "api",
      namespace: "test",
    }));
    b.onLoad({ filter: /.*/, namespace: "test" }, () => ({
      contents: `export const send=(cmd,p)=>window.mail("${role}",cmd,p)`,
    }));
    b.onResolve({ filter: /\?worker&url$/ }, () => ({
      path: "gate",
      namespace: "gate",
    }));
    b.onLoad({ filter: /.*/, namespace: "gate" }, () => ({
      contents: `export default "/gate.js"`,
    }));
  },
});
await build({
  entryPoints: ["src/voice-gate-worklet.ts"],
  outfile: join(dir, "gate.js"),
  bundle: true,
});
for (const role of ["dj-1", "dj-2", "stock"])
  await build({
    ...(role === "stock"
      ? { entryPoints: [join(old, "voice-call.ts")] }
      : {
          stdin: {
            contents: `export { VoiceCall } from "./voice-call"; export { VoiceAudio } from "./voice-audio";`,
            resolveDir: resolve("src"),
            loader: "ts",
          },
        }),
    outfile: join(dir, role + ".js"),
    format: "esm",
    bundle: true,
    plugins: [local(role === "stock" ? "dj-3" : role)],
  });
const server = await serve(dir);
let edge;
let failed;
try {
  edge = await browser(join(dir, "profile"), dir, [
    "--mute-audio",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ]);
  const p = edge.page;
  await p.call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/",
  });
  await delay(400);
  console.log(
    await p.evaluate(`(async()=>{
    const roles=["dj-1","dj-2","dj-3"];
    const queues={},ended={},sent=[],present=new Set(["dj-1","dj-2"]);
    let number=14, offline=false;
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    const passed=[];
    function verify(ok,msg){if(!ok)throw Error(msg+" "+JSON.stringify({ended,passed}))}
    async function until(fn,msg,ms=12000){
      const end=performance.now()+ms;
      while(performance.now()<end){if(fn())return performance.now()-end+ms; await wait(40)}
      verify(false,msg)
    }
    const step=msg=>passed.push(msg);
    for(const r of roles)queues[r]=[];
    window.mail=async(me,cmd,p)=>{
      verify(cmd==="sharing"&&p.action==="voice","unexpected request");
      if(offline)throw Error("Voice requires an active DJ");
      if(p.to){sent.push([me,p.to,p.signal]);queues[p.to].push([me,JSON.parse(JSON.stringify(p.signal))]);return}
      return {me,room:number,peers:[...present].filter(x=>x!==me),signals:queues[me].splice(0)};
    };
    const people=()=>[...present].map(role=>({role,name:role,connected:true,live:true,access:"member",build:{network:{minor:12}}}));
    const room=(role,patch)=>({online:true,role,public_id:"lab",reconnects:0,...patch,group:{network:{minor:12},timing:{generation:1},ended:null,people:people(),...patch?.group}});
    let microphones=0;
    const real=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async()=>{microphones++;throw new DOMException("Denied","NotAllowedError")};
    const levels={};
    async function make(role){
      const {VoiceCall,VoiceAudio}=await import("/"+role+".js");
      const audio=new VoiceAudio({threshold:null,hang:400,gain:1});
      await audio.setOutput();
      const met=[];
      const call=new VoiceCall(room(role),audio,{refresh(){},finish:r=>ended[role]=r,met:(id,here)=>met.push([id,here]),level:()=>levels[role]??{volume:1,muted:false},reconnecting(){}});
      call.start();
      return {call,audio,met,link:id=>call.links.get(id)};
    }
    const a=await make("dj-1"),b=await make("dj-2");
    await until(()=>a.call.stateOf("dj-2")==="in"&&b.call.stateOf("dj-1")==="in","no direct connection");
    verify(microphones===0,"listening asked for a microphone");
    step("just listen");
    verify(!await a.audio.openMic(undefined,true)&&microphones===1&&a.audio.micMessage&&a.call.stateOf("dj-2")==="in","denial ended listening");
    step("denied");

    // A tone stands in for a voice.
    const lab=new AudioContext(),tone=lab.createOscillator(),mic=lab.createMediaStreamDestination();
    const loud=lab.createGain();loud.gain.value=.5;tone.connect(loud).connect(mic);tone.start();
    navigator.mediaDevices.getUserMedia=async()=>new MediaStream([mic.stream.getAudioTracks()[0].clone()]);
    let allow="off";
    a.audio.allow=()=>allow;
    verify(await a.audio.openMic(undefined,true),"no gate: "+a.audio.micMessage);
    a.call.useMic();
    const hears=()=>b.link("dj-1").peer.level();
    async function silent(msg,ms=1500){let max=0;const end=performance.now()+ms;while(performance.now()<end){max=Math.max(max,hears());await wait(20)}verify(max<.0005,msg+" "+max)}
    await wait(600);
    verify(a.audio.report.level>-30,"the meter needs the microphone");
    await silent("a closed gate leaked");
    allow="talk";a.audio.renew();
    const opened=await until(()=>hears()>.1,"no synthetic audio");
    const peak=hears();
    step("talk "+Math.round(opened)+" ms");
    allow="off";a.audio.renew();
    const closed=await until(()=>hears()<.0005,"talk did not end");
    step("release "+Math.round(closed)+" ms");
    allow="talk";a.audio.renew();await until(()=>hears()>.1,"no second talk");
    // The page stops answering, as when it freezes.
    const answer=a.audio.renew;a.audio.renew=()=>{};
    const froze=await until(()=>hears()<.0005,"a frozen page kept talking",2500);
    step("frozen page silent after "+Math.round(froze)+" ms");
    a.audio.renew=answer;
    await until(()=>hears()>.1,"talk did not resume");
    a.audio.mute(true);
    await until(()=>hears()<.0005,"mute leaked",1500);await silent("muted",600);
    a.call.setFlags(true,false);
    await until(()=>b.link("dj-1").muted===true,"mute badge");
    a.audio.mute(false);a.call.setFlags(false,false);
    await until(()=>hears()>.1,"unmute failed");
    a.audio.hearBack(true);
    await until(()=>hears()<.0005,"the mic test reached a friend",1500);
    a.audio.hearBack(false);
    await until(()=>hears()>.1,"talk after the test");
    step("mute and test");
    levels["dj-2"]={volume:.1,muted:false};b.call.setLevel("dj-1");
    await until(()=>hears()>.01&&hears()<.13,"volume not applied");
    levels["dj-2"]={volume:1,muted:true};b.call.setLevel("dj-1");
    await until(()=>hears()<.001,"mute for me not applied");
    levels["dj-2"]={volume:2,muted:false};b.call.setLevel("dj-1");
    await until(()=>hears()>1.4*peak,"200% not applied");
    levels["dj-2"]=undefined;b.call.setLevel("dj-1");
    step("volumes");

    // Same room under a new public name keeps the call, with the room away too.
    a.call.sync(room("dj-1",{public_id:"other",reconnects:3}));
    offline=true;a.call.sync({...room("dj-1"),online:false});
    await until(()=>a.call.state==="reconnecting","no reconnecting state");
    verify(hears()>.05,"a lost room cut the voice");
    await wait(3000);offline=false;
    await until(()=>a.call.state==="in","did not come back");
    verify(ended["dj-1"]===undefined&&a.call.stateOf("dj-2")==="in","reconnect ended voice");
    step("room reconnect");

    // A link that dies is dialled again.
    b.link("dj-1").peer.close();
    const again=await until(()=>a.link("dj-2")?.tries>0,"dead link not noticed",40000)+await until(()=>a.call.stateOf("dj-2")==="in"&&b.call.stateOf("dj-1")==="in"&&hears()>.1,"no redial",30000);
    step("redial after "+(again/1000).toFixed(1)+" s");

    // Headphones pulled out: silence at once, and never another output.
    const all=navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
    const list=await all();const out=list.find(d=>d.kind==="audiooutput"&&d.deviceId&&!["default","communications"].includes(d.deviceId));
    let output="no fake output to pull";
    if(out){
      await b.audio.setOutput({id:out.deviceId,label:out.label});
      navigator.mediaDevices.enumerateDevices=async()=>(await all()).filter(d=>d.deviceId!==out.deviceId);
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      verify(b.audio.element?.muted===true,"not silent at once");
      await until(()=>b.audio.outputLost&&!b.audio.element,"lost headphones not noticed");
      navigator.mediaDevices.enumerateDevices=all;
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      await until(()=>!b.audio.outputLost&&b.audio.element?.sinkId===out.deviceId,"headphones did not return");
      output="lost and back";
    }
    if(out){
      // The crowd's mix moved to these headphones: silent, even as devices come and go.
      b.audio.bar(true);
      verify(!b.audio.element,"voices still play to the crowd");
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      await wait(300);
      await b.audio.setOutput({id:out.deviceId,label:out.label});
      verify(!b.audio.element,"a device change played voices to the crowd");
      b.audio.bar(false);
      await b.audio.setOutput({id:out.deviceId,label:out.label});
      verify(b.audio.element?.sinkId===out.deviceId,"the output did not come back");
      output+=", silent for the crowd";
    }
    step("output "+output);

    // Stock 0.7.12 joins.
    present.add("dj-3");
    for(const [x,r] of [[a,"dj-1"],[b,"dj-2"]])x.call.sync(room(r));
    const {VoiceCall:Stock}=await import("/stock.js");
    const stockRoom=()=>({...room("dj-3")});
    let c=new Stock(stockRoom(),()=>{},r=>ended["dj-3"]=r);
    await c.start("");
    await until(()=>c.peers.get("dj-1")?.state==="connected"&&c.peers.get("dj-2")?.state==="connected"&&a.call.stateOf("dj-3")==="in","stock did not connect",20000);
    await until(()=>c.peers.get("dj-1").level()>.1,"stock cannot hear");
    allow="off";a.audio.renew();
    await until(()=>c.peers.get("dj-1").level()<.0005,"stock hears a closed gate");
    await c.enableMic("");c.talk(true);
    await until(()=>a.link("dj-3").peer.level()>.1,"stock is not heard");
    a.call.setFlags(true,true);await wait(2600);
    const toStock=sent.filter(([,to])=>to==="dj-3").map(([,,s])=>Object.keys(s).filter(k=>s[k]!==undefined)).flat();
    verify(!["muted","deaf","again"].some(k=>toStock.includes(k)),"stock was sent new fields");
    step("stock both ways");
    a.link("dj-3").peer.close();a.link("dj-3").peer.pc.onconnectionstatechange=null;
    a.link("dj-3").down=performance.now()-6000;
    Object.defineProperty(a.link("dj-3").peer,"state",{value:"disconnected"});
    await until(()=>a.link("dj-3")?.tries===1,"no redial of stock",20000);
    await until(()=>a.call.stateOf("dj-3")==="in"&&a.link("dj-3").peer.level()>.1&&c.peers.get("dj-1")?.state==="connected","stock redial failed",30000);
    step("stock redial");

    // Removed from the room: gone in the same step, without waiting.
    present.delete("dj-3");
    a.call.sync(room("dj-1"));
    verify(!a.link("dj-3"),"a removed DJ stayed");
    b.call.sync(room("dj-2"));c.stop();
    step("removed at once");
    // Another room under the same window.
    number=15;
    await until(()=>ended["dj-1"]!==undefined&&ended["dj-2"]!==undefined,"stayed with another room");
    verify(!a.call.links.size&&!b.call.links.size,"links outlived the room");
    step("new room number");
    a.audio.close();b.audio.close();
    verify(!a.audio.track,"microphone still open");
    tone.stop();await lab.close();
    return passed.join("\\n");
  })()`),
  );
} catch (e) {
  failed = e;
} finally {
  edge?.close();
  server.close();
}
if (failed) {
  console.error(String(failed.message).slice(0, 1500));
  process.exit(1);
}
process.exit(0);
