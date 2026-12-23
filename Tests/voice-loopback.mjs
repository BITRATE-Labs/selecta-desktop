// Synthetic only. No hardware capture, external signaling, or audible output.
import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
const dir = mkdtempSync(join(tmpdir(), "selecta-voice-"));
writeFileSync(
  join(dir, "index.html"),
  "<!doctype html><title>Voice test</title>",
);
for (const role of ["host", "friend"]) {
  await build({
    entryPoints: ["src/voice-call.ts"],
    outfile: join(dir, role + ".js"),
    format: "esm",
    bundle: true,
    plugins: [
      {
        name: "local-mail",
        setup(b) {
          b.onResolve({ filter: /^\.\/api$/ }, () => ({
            path: "api",
            namespace: "test",
          }));
          b.onLoad({ filter: /.*/, namespace: "test" }, () => ({
            contents:
              'export const send=(cmd,p)=>window.mail("' + role + '",cmd,p)',
          }));
        },
      },
    ],
  });
}
const server = await serve(dir);
let edge;
try {
  edge = await browser(join(dir, "profile"), dir, [
    "--mute-audio",
    "--use-fake-device-for-media-stream",
  ]);
  const p = edge.page;
  await p.call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/",
  });
  await delay(400);
  console.log(
    await p.evaluate(`(async()=>{
    const queues={friend:[],host:[]};
    const errors=[];
    function verify(ok,msg){if(!ok)throw Error(msg+" "+JSON.stringify(errors))}
    async function until(fn,msg){
      for(let i=0;i<150;i++){if(fn())return; await new Promise(r=>setTimeout(r,80))}
      verify(false,msg)
    }
    window.mail=async(me,cmd,p)=>{
      verify(cmd==="sharing"&&p.action==="voice","unexpected request");
      if(p.to){queues[p.to].push([me,p.signal]);return}
      return {me,room:14,peers:Object.keys(queues).filter(x=>x!==me),signals:queues[me].splice(0)};
    };
    const group={network:{minor:12},timing:{generation:1},people:Object.keys(queues).map(role=>({role,connected:true,live:true,access:"member",build:{network:{minor:12}}}))};
    const state=role=>({online:true,group,role,public_id:"lab",reconnects:0});
    const make=async role=>new (await import("/"+role+".js")).VoiceCall(state(role),()=>{},e=>errors.push(e));
    let requests=0;
    navigator.mediaDevices.getUserMedia=async()=>{requests++;throw new DOMException("Denied","NotAllowedError")};
    const a=await make("host"),b=await make("friend");
    await Promise.all([a.start(""),b.start("")]);
    await until(()=>b.peers.get("host")?.state==="connected","no direct connection");
    verify(requests===0,"mic requested at join");
    await a.enableMic("");
    verify(requests===1&&!a.micReady&&a.message&&a.ready,"permission denial did not preserve listening");
    const ctx=new AudioContext(),tone=ctx.createOscillator(),mic=ctx.createMediaStreamDestination();
    tone.connect(mic);tone.start();
    const track=mic.stream.getAudioTracks()[0];
    navigator.mediaDevices.getUserMedia=async()=>mic.stream;
    await a.enableMic("");
    verify(!track.enabled&&a.micReady,"mic must start muted");
    a.talk();
    const peer=b.peers.get("host");
    await until(()=>peer.level()>.1,"no synthetic audio");
    const peak=peer.level();
    peer.setLevel(.1,false);
    await until(()=>peer.level()>.01&&peer.level()<.13,"volume not applied");
    peer.setLevel(.1,true);
    await until(()=>peer.level()<.001,"mute not applied");
    peer.setLevel(.8,false);
    await until(()=>peer.level()>.1,"unmute failed");
    window.dispatchEvent(new Event("blur"));
    verify(!track.enabled&&!a.talking,"focus loss did not mute mic");
    await until(()=>peer.level()<.005,"mic still audible");
    a.talk(true);
    a.sync({...state("host"),reconnects:1});
    verify(track.readyState==="ended"&&!a.peers.size,"room change kept mic");
    await until(()=>!b.peers.size,"voice leave not propagated");
    b.stop();tone.stop();await ctx.close();
    return {peak,muted:true,denied:true,disconnected:true}
  })()`),
  );
} finally {
  edge?.close();
  server.close();
}
