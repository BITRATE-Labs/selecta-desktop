// A desk without a backend for checks of the real UI in a headless browser.
// The page's query picks the state: ?flx&playing&crash and so on.
import { browserSettings } from "./fake-settings.mjs";

// Five-minute fixture tracks use 150 display bins per second. Each compact
// waveform has four magnitude bytes per bin followed by a signed peak pair.
function deskWave(id) {
  const bins = 300 * 150;
  const out = new Uint8Array(bins * 6);
  const seed = (Number.parseInt(id?.[0], 16) || 0) % 8;
  for (let i = 0; i < bins; i++) {
    const beat = (i * 174) / (60 * 150);
    const hit = Math.exp(-6 * (beat % 1));
    const hat = Math.exp(-14 * ((beat * 2) % 1));
    const bar = Math.floor(beat / 4);
    const level = [0.62, 0.82, 0.54, 1, 0.87, 0.58][
      (Math.floor(bar / 8) + seed) % 6
    ];
    const bass = hit * (0.8 + 0.2 * Math.cos(bar + seed));
    const mid = (0.34 + 0.18 * Math.sin(beat * 2 + seed)) * (1 - hit);
    const high = hat * (0.3 + 0.18 * Math.cos(beat * 1.3 + seed));
    const peak = level * Math.min(1, bass + mid + high);
    out[4 * i] = Math.round(255 * peak);
    out[4 * i + 1] = Math.round(255 * level * bass);
    out[4 * i + 2] = Math.round(255 * level * mid);
    out[4 * i + 3] = Math.round(255 * level * high);
    const p = Math.round(121 * peak);
    out[4 * bins + 2 * i] = 128 + p;
    out[4 * bins + 2 * i + 1] = 128 - p;
  }
  return out.buffer;
}

export const mock = `
const fixtureWave=${deskWave.toString()};
const ask=new URLSearchParams(location.search);
if(ask.has("fresh"))localStorage.clear();else {
 localStorage.setItem("selecta-setup-v1","done");
 if(!ask.has("features"))localStorage.setItem("selecta.feature.vault-sync-v1","done");
}
if(ask.has("firstset"))localStorage.removeItem("selecta-performance-setup-v1");else if(window===top)localStorage.setItem("selecta-performance-setup-v1","done");
if(ask.has("name"))localStorage.setItem("selecta-room-name",ask.get("name"));
if(ask.has("startroom"))localStorage.setItem("selecta-startup-room-v1",JSON.stringify({version:1,dj:"BASIC",name:"BASIC",listed:false,requests:true,autoApprove:false,openControl:false,reactions:true}));
localStorage.setItem("selecta.text.v1",ask.get("text")??"100");
localStorage.setItem("selecta-control-choices-v1",JSON.stringify({policy:ask.has("locked")?"hardware":"assist"}));
for(const k of Object.keys(localStorage)){try{const v=JSON.parse(localStorage[k]);if(!v?.pages)continue;for(const p of Object.values(v.pages))p.deckCount=+(ask.get("decks")??4);localStorage.setItem(k,JSON.stringify(v));}catch{}}
const n8=(f)=>Array.from({length:8},(_,i)=>f(i));
const blank="0".repeat(64);
const id=(i)=>String(i+1).repeat(64);
const titles=["Orchard Wire","Late Signal","Glass Harbour","Second Rain"];
const deck=(i)=>({id:i<window.N?id(i):blank,rev:1,length:i<window.N?48000*300:0,marks:{bpm:i<window.N?174:120,grid:0,cue:0,drop:i<window.N?48000*66:0},pos:48000*(40+i),playing:false,holding:false,loop_in:0,loop_out:0,sync:false,leader:0,assign:i%2?1:-1,lock:true,pitch:0,range:6,trim:1,low:1,mid:1,high:1,color:0,fader:1,owner:null,offered:false,starts:1,has_grid:true});
window.N=Math.min(4,+(ask.get("decks")??4));
const snap=window.snap={token:1,recent:[],generation:1,deck_settings:{sync:false,lock:true,remember:false,live_eject:false,smart_load:true,jog_breaks_sync:false,confirm_close:false,studio:false,stem_cache:0,last:n8(()=>({sync:null,lock:null,assign:null,bank:"jump",page:0}))},
pads:{banks:n8(()=>"jump"),pages:n8(()=>0),flash:n8(()=>0),quant:n8(()=>false),lead:null,layer:n8(()=>false),dual:[false,false],layer_key:[false,false],shift:n8(()=>false),bend_only:n8(()=>false)},
checking:n8(()=>false),importing:{active:false},samples:[],
view:{at:0,sampled:0,board:{decks:n8(deck),cross:1,master:.8,fx:"filter",output:undefined},phones:{cue:n8(()=>false),master:false,blend:0,level:.7},levels:{a:0,b:0,c:0,d:0,e:0,f:0,g:0,h:0,master:0,phones:0,pre_fader:n8(()=>0),pre_rms:n8(()=>0)}},
audio:{detail:"",running:true,error:"",separate:true,choice:{main:"",phones:"",pair:0},local:{mic:0,mic_low:1,mic_high:1,mic_level:1,booth:1,speakers:1,input:n8(()=>0),line:n8(()=>false)},overloads:0,devices:[]},
room:{role:"solo",online:false,invite:"",notice:0,message:"",reconnects:0,blocked:0,rtt_ms:0,control_scheduled:true,socket_scheduled:true,lead_ms:0,stale:0,missed:0,loading_error:n8(()=>null)},warning:"",learning:null,midi_targets:ask.has("locked")?["mix.cross"]:[]};
if(ask.has("fresh"))Object.assign(snap.deck_settings,{smart_load:false,jog_breaks_sync:true});
window.sent=[];window.calls=[];
snap.recordings={automatic:true,active:null,folder:"C:/Sets",custom:false,free:2**38,active_free:2**38,stopped:null};
if(ask.has("flx")){snap.controller="FLX10";snap.room.online=true;snap.audio.choice.main="Speakers (Realtek(R) Audio)";}
if(ask.has("playing"))[0,1].forEach(i=>snap.view.board.decks[i].playing=true);
if(ask.has("empty"))snap.view.board.decks.forEach(d=>{d.id=blank;d.length=0});
if(ask.has("remember"))snap.deck_settings={...snap.deck_settings,remember:true,last:n8(i=>({sync:i<+ask.get("remember"),lock:true,assign:null,bank:"jump",page:0}))};
window.joinRoom=()=>{snap.room={...snap.room,role:"dj-1",online:true,invite:"x",group:{network:{major:1,minor:1,min_minor:1},samples:[],people:[{role:"dj-1",name:"Me",access:"owner",live:true,connected:true,rtt_ms:9,build:{app:"0.7.12",network:{major:1,minor:1,min_minor:1}}},{role:"dj-2",name:"Friend",access:"member",live:true,connected:true,rtt_ms:9,build:{app:"0.7.12",network:{major:1,minor:1,min_minor:1}}}],timing:{hosted:true,leader:null,generation:1,switched_at:null,proposal:null},ballot:null,settings:{listing:null,listed:"",requests:false,reactions:false,open_control:false,deck_grants:[]},requests:[],reactions:[],ended:null,decks:n8(()=>null),transfers:[],clock:"",phase:"",received:0,sent:0,gaps:0,during_play:0,waits:[],held:0,recovered:0,misses:0,buffer_ms:0,correction:0,prefetch:true}};snap.view.board.decks.forEach((d,i)=>d.owner=i%2?"dj-2":"dj-1");snap.view.board.decks[2].owner="dj-2";snap.token++;};
const songs=n8(i=>i).slice(0,4).map(i=>({id:id(i),title:titles[i],artist:"Test artist",key:"4A",marks:deck(i).marks,tagged:true,path:"x.wav",onGrid:true,primary_drop:48000*66,phrases:[{at:48000*66,kind:"drop",origin:"manual"}]}));
// ?library=N adds N tracks, and playlists of the DJ's own and from Rekordbox.
// With &beatport also one Beatport playlist of each kind.
let catalog;
if(ask.has("library")){
 for(let i=0;i<+ask.get("library");i++)songs.push({...songs[0],id:(i+16).toString(16).padStart(64,"0"),title:"Night Drive "+i,artist:"Artist "+i%97});
 songs.push({...songs[0],id:"f".repeat(64),title:"Key Lock Dub",artist:"Artist 98"});
 const list=(key,name,...folder)=>({key,name,folder,ids:songs.slice(0,40).map(s=>s.id)});
 const nights=Array.from({length:60},(_,i)=>list("rb-"+i,"Night "+i,"Sets","Older"));
 catalog={local:{},playlists:[list("mine-1","Friday night"),list("mine-2","Warm up")],
  linked:{file:"collection.xml",stamp:"1",items:{},missing:0,skipped_refs:0,lists:[...nights,list("rb-key","Key lock drums","Sets","2026")],
   outline:[{key:"sets",name:"Sets",depth:0,at:0},{key:"older",name:"Older",depth:1,at:0},{key:"2026",name:"2026",depth:1,at:60}]}};
 if(ask.has("beatport")){
  const items=[{id:"7",title:"Shelf Song",artist:"Artist 99",label:"",isrc:"",key:"4A",bpm:174,seconds:300}];
  const sets=[["bp-playlist-1","My Beatport picks"],["bp-rekordbox-2","Cached picks",1.7e9],["bp-rekordbox-3","Uncached picks"]];
  catalog.beatport={pinned:{},files:{},sets:Object.fromEntries(sets.map(([key,name,cached])=>[key,{key,name,items,cached}]))};
 }
}
// ?linked: a library of the size of a large real one that came from Rekordbox
// by itself. 16,000 tracks in 700 folders, 600 playlists and 20 leftover Mac
// files, which only an older desk still sends. &own: 40 of the folders are in
// two music folders the DJ added, and three files came from other places.
if(ask.has("linked")){
 const path=(i)=>{const f=i%700,own=ask.has("own")&&f<40;return (own?f<30?"D:\\\\Crates\\\\Style "+f%6:"E:\\\\Backup\\\\Crates":"F:\\\\Archive\\\\Label "+f%50)+"\\\\Release "+f+"\\\\"+i+".flac";};
 const base=songs[0],row=(i)=>({...base,id:(i+16).toString(16).padStart(64,"0"),title:"Track "+String(i).padStart(5,"0"),artist:"Artist "+i%97,path:path(i)});
 songs.length=0;
 for(let i=0;i<16000;i++)songs.push(row(i));
 if(ask.has("own"))for(let i=0;i<3;i++)songs.push({...row(16100+i),title:"Dropped file "+i,path:"C:\\\\Desk\\\\"+i+".wav"});
 const lists=[],outline=[];
 for(let i=0;i<600;i++){const y="Year "+(i/60|0),m="Month "+(i/10|0)%6;
  if(i%60===0)outline.push({key:"y"+i,name:y,depth:0,at:i});
  if(i%10===0)outline.push({key:"m"+i,name:m,depth:1,at:i});
  lists.push({key:"rk-list-"+i,name:"Set "+i,folder:[y,m],ids:songs.slice(i*20,i*20+20).map(s=>s.id)});}
 const items={};
 if(!ask.has("clean"))for(let i=0;i<20;i++){items["unavailable-"+i]={fields:{Name:"._"+i,Location:"F:\\\\Archive\\\\._"+i+".mp3"},issue:"This entry needs a supported local audio file",cues:[],tempos:[],markers:[]};lists[i].ids.splice(3,0,"unavailable-"+i);}
 catalog={local:{},playlists:[{key:"mine-1",name:"Friday night",folder:[],ids:songs.slice(0,30).map(s=>s.id)},{key:"mine-2",name:"Warm up",folder:[],ids:songs.slice(30,50).map(s=>s.id)}],
  linked:{file:"collection.xml",stamp:"1",items,missing:Object.keys(items).length,skipped_refs:0,lists,outline},
  beatport:{pinned:{},files:{},roots:ask.has("own")?["D:\\\\Crates","E:\\\\Backup\\\\Crates"]:[],sets:{}}};
 // &more: 14 own playlists and a Beatport shelf too.
 if(ask.has("more")){
  ["Peak time","Closers","Festival 2026","Rollers","Vocal","Tools","New this week","B2B with Alex","Liquid","Jungle","Radio","Requests"].forEach((name,i)=>catalog.playlists.push({key:"mine-"+(i+3),name,folder:[],ids:songs.slice(i*9,i*9+9).map(s=>s.id)}));
  const items=[{id:"7",title:"Shelf Song",artist:"Artist 99",label:"",isrc:"",key:"4A",bpm:174,seconds:300}];
  catalog.beatport.sets=Object.fromEntries(["My Beatport picks","Hype chart","To buy","Techno weekly"].map((name,i)=>["bp-playlist-"+i,{key:"bp-playlist-"+i,name,items}]));
 } // &every: a library of every other program, another computer, and two links.
 if(ask.has("every")){
  catalog.collections=Object.fromEntries(["serato","virtualdj","traktor","engine","usb","mixxx","djay","itunes","musicbee","mediamonkey"].map((key,i)=>[key,{link:{file:key,stamp:"1",items:{},missing:0,skipped_refs:0,lists:[{key:key+"-1",name:"Crate "+(i+1),folder:[],ids:songs.slice(i*5,i*5+20).map(s=>s.id)}]}}]));
  for(const at of ["ref:soundcloud:5","ref:beatport:7"]){items[at]={fields:{Name:"Linked song",Artist:"Artist 99"},issue:"Streaming reference",cues:[],tempos:[],markers:[]};lists[0].ids.unshift(at);}
 }

}
// ?shared: two other DJs in the room share their playlists, in pages of 40 as
// the desk sends them. &shared=N makes the first one's library N lists larger.
const lent=window.lent=[];
const lend=(owner,...rows)=>{const lists=rows.map(([title,...folder],i)=>({key:owner+"-"+i,title,folder,browse:true,preview:true,dj:true,download:false,contribute:false})).filter(l=>l.title!==gone);
 for(let i=0;i<lists.length;i+=40)lent.push({op:"index",owner,revision:1,offset:i,more:i+40<lists.length,lists:lists.slice(i,i+40)});};
// Only this many pages arrive, and not the list named in gone.
window.pages=Infinity;
let gone;
window.shareLists=(without)=>{
 gone=without;
 lend("host",["All tracks"],["Zero hour"],["After dark"],["Peak time","Rekordbox","Sets","2026"],["Openers","Rekordbox","Sets","2026"],["Closers","Rekordbox","Sets"],["Warm up","Rekordbox"],...Array.from({length:+ask.get("shared")||0},(_,i)=>["Crate "+i,"Rekordbox","Archive "+(i>>5)]),...(ask.has("deep")?[["Peak","Rekordbox","Sets","2026","Summer"]]:[]));
 lend("dj-2",["All tracks"],["Zebra"],["Openers"],["Apple"]);
};
// ?people=N: N other DJs in the room, each with lists of their own and folders.
// Take one out of crew and they have left. Alex has a profile with a picture.
const crew=window.crew=["Alex","Mira","Jonas","Sam Reed","Kit","Priya","Theo","Noor"].slice(0,+ask.get("people")||0).map((name,i)=>({role:"dj-"+(i+2),name,...(i?{}:{profile:{id:"p1",slug:"alex"}})}));
window.sharePeople=()=>{
 joinRoom();
 const [me,friend]=snap.room.group.people;
 snap.room.group.people=[me,...crew.map(p=>({...friend,...p}))];
 for(const [i,{role}] of crew.entries())lend(role,["All tracks"],["Warm up"],["Peak time"],["Closers"],["After hours"],...Array.from({length:12+i*9},(_,n)=>["Set "+(n+1),"Rekordbox",n<6?"2026":"2025"]));
};
const storedSettings=JSON.parse(localStorage.getItem("test.settings")||"null");
if(storedSettings?.about){
 if(ask.has("startroom"))storedSettings.values["room.startup"]=JSON.parse(localStorage.getItem("selecta-startup-room-v1"));
 if(ask.has("text"))storedSettings.values["display.textSize"]=Number(ask.get("text"));
 if(ask.has("decks"))storedSettings.values["view.deckCount"]=Number(ask.get("decks"));
 localStorage.setItem("test.settings",JSON.stringify(storedSettings));
}
const reply=(req)=>{
 calls.push(req.cmd);
 switch(req.cmd){
  case "settings": return (${browserSettings})(req);
  case "deck_setting":
    if(req.setting==="analysis_bpm")reply({cmd:"settings",set:{analysis_bpm:req.value}});
    if(typeof req.on==="boolean" && req.setting in snap.deck_settings){
      snap.deck_settings[req.setting]=req.on;
      reply({cmd:"settings",set:{[req.setting]:req.on}});
      snap.token++;
    }
    return null;
  case "snapshot": {if(ask.has("every"))snap.computers??=[{id:"c1",name:"Laptop",online:true}];const now=structuredClone(snap); delete snap.navigation; return now;}
  case "library": return {songs,demos:[],root:"",qa:"",generation:1,catalog,discovery:ask.has("rgb")?{waveform:"rgb",files:[]}:undefined};
  case "mix_pair": (window.mixPairs??=[]).push(req);return null;
  case "play_all": window.lastStart=req;return null;
  case "stop_all": (window.stops??=[]).push(req);return null;
  case "control": {const c=req.change; sent.push(req); const b=snap.view.board; if(c.op==="cross"||c.op==="master")b[c.op]=c.value; else b.decks[c.side][c.op]=c.value; snap.token++; return null;}
  case "computers": return req.action==="browser_view" ? null : {offer:null};
  case "sharing": {
   if(req.action==="fetch")lent.push({op:"page",owner:req.owner,key:req.key,more:false,tracks:[3,1,2,0].map(i=>({id:id(i),title:titles[i],artist:"Shared artist",key:"4A",marks:deck(i).marks,tagged:true,has_grid:true})).map(window.read??(t=>t))});
   const events=pages>0?lent.splice(0,1):[];pages-=events.length;
   return {room:1,people:ask.has("people")?crew.map(({role,name})=>({role,name})):[{role:"host",name:"Alex"},{role:"dj-2",name:"Friend"}],events,active:!!events.length,roomShare:false};}
  case "log": return req.action==="crashed"&&ask.has("crash");
  case "room": return ask.has("startroom")?"previous":"skip";
  case "agent": return {level:"off"};
  case "agent_bridge": if(req.claim)return window.agentAsks; window.agentSays=req; return null;
  case "stage": if(ask.has("visuals"))return {enabled:true,url:location.origin+"/",clients:1};
  case "obs": return {enabled:false};
  case "visuals": return ask.has("visuals")?{media:[],layouts:{},shows:{}}:null;
  case "obs_control":
   if(window.obsFails)throw "no answer";
   if(req.action!=="watch"){
    (window.obsAsked??=[]).push(req);
    return req.action==="startup"?{sound:false,stage:false}:null;
   }
   return ask.has("visuals")?{stream:window.stream??null,visuals:structuredClone(window.visuals??{state:"off"}),output:structuredClone(window.output),obs:structuredClone(window.obs??{state:"connected",collection:"Rehearsal",port:4455,typed:false,trouble:null,added:[]})}:null;
  case "vrdex_picture": return "data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><path fill="#7a4fd0" d="M0 0h36v36H0z"/><circle cx="18" cy="14" r="7" fill="#ffd9b8"/><path fill="#ffd9b8" d="M4 36a14 12 0 0 1 28 0z"/></svg>');
  case "stem_cache": return 0;
  case "selecta_analytics": if(req.row)calls.push("usage-row"); return ask.has("usage");
  case "updates": return window.updates?.(req)??{policy:"off"};
  case "audio_devices": return [];
  case "takes": return [];
  case "asio_drivers": return new Promise(r=>setTimeout(r,+(ask.get("slow")??0),["DDJ-FLX10 ASIO"]));
  case "features": case "flags": case "labs": return {kind:"release",development:ask.has("dev"),on:{...(ask.has("flx")?{flx:true,asio:true}:{}),...(ask.has("stems")?{stems:true}:{}),...(ask.has("visuals")?{stage:true}:{})},list:[]};
  case "midi": return {profile:{},ports:[],settings:{},mapping:{controls:{}},check:null};
 }
 return null;
};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},transformCallback:()=>1,invoke:async(cmd,a)=>cmd==="request"?reply(a.req):cmd==="waveform"?fixtureWave(a?.id):null};
`;
