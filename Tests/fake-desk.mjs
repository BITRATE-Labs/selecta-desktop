// A desk without a backend for checks of the real UI in a headless browser.
// The page's query picks the state: ?flx&playing&crash and so on.
export const mock = `
const ask=new URLSearchParams(location.search);
if(ask.has("fresh"))localStorage.clear();else localStorage.setItem("selecta-setup-v1","done");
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
const snap=window.snap={token:1,recent:[],generation:1,deck_settings:{sync:false,lock:true,remember:false,live_eject:false,smart_load:true,confirm_close:false,studio:false,stem_cache:0,last:n8(()=>({sync:null,lock:null,assign:null,bank:"hot_cue",page:0}))},
pads:{banks:n8(()=>"hot_cue"),pages:n8(()=>0),flash:n8(()=>0),quant:n8(()=>false),lead:null,layer:n8(()=>false),dual:[false,false],layer_key:[false,false],shift:n8(()=>false),bend_only:n8(()=>false)},
checking:n8(()=>false),importing:{active:false},samples:[],
view:{at:0,sampled:0,board:{decks:n8(deck),cross:1,master:.8,fx:"filter",output:undefined},phones:{cue:n8(()=>false),master:false,blend:0,level:.7},levels:{a:0,b:0,c:0,d:0,e:0,f:0,g:0,h:0,master:0,phones:0,pre_fader:n8(()=>0),pre_rms:n8(()=>0)}},
audio:{detail:"",running:true,error:"",separate:true,choice:{main:"",phones:"",pair:0},local:{mic:0,mic_low:1,mic_high:1,mic_level:1,booth:1,speakers:1,input:n8(()=>0),line:n8(()=>false)},overloads:0,devices:[]},
room:{role:"solo",online:false,invite:"",notice:0,message:"",reconnects:0,blocked:0,rtt_ms:0,control_scheduled:true,socket_scheduled:true,lead_ms:0,stale:0,missed:0,loading_error:n8(()=>null)},warning:"",learning:null,midi_targets:ask.has("locked")?["mix.cross"]:[]};
window.sent=[];window.calls=[];
snap.recordings={automatic:true,active:null,folder:"C:/Sets",custom:false,free:2**38,active_free:2**38,stopped:null};
if(ask.has("flx")){snap.controller="FLX10";snap.room.online=true;snap.audio.choice.main="Speakers (Realtek(R) Audio)";}
if(ask.has("playing"))[0,1].forEach(i=>snap.view.board.decks[i].playing=true);
if(ask.has("empty"))snap.view.board.decks.forEach(d=>{d.id=blank;d.length=0});
if(ask.has("remember"))snap.deck_settings={...snap.deck_settings,remember:true,last:n8(i=>({sync:i<+ask.get("remember"),lock:true,assign:null,bank:"hot_cue",page:0}))};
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
 catalog={local:{},jumps:[],playlists:[list("mine-1","Friday night"),list("mine-2","Warm up")],
  linked:{file:"collection.xml",stamp:"1",items:{},missing:0,skipped_refs:0,lists:[...nights,list("rb-key","Key lock drums","Sets","2026")],
   outline:[{key:"sets",name:"Sets",depth:0,at:0},{key:"older",name:"Older",depth:1,at:0},{key:"2026",name:"2026",depth:1,at:60}]}};
 if(ask.has("beatport")){
  const items=[{id:"7",title:"Shelf Song",artist:"Artist 99",label:"",isrc:"",key:"4A",bpm:174,seconds:300}];
  const sets=[["bp-playlist-1","My Beatport picks"],["bp-rekordbox-2","Cached picks",1.7e9],["bp-rekordbox-3","Uncached picks"]];
  catalog.beatport={pinned:{},files:{},sets:Object.fromEntries(sets.map(([key,name,cached])=>[key,{key,name,items,cached}]))};
 }
}
const reply=(req)=>{
 calls.push(req.cmd);
 switch(req.cmd){
  case "snapshot": return structuredClone(snap);
  case "library": return {songs,demos:[],links:[],root:"",qa:"",generation:1,catalog};
  case "control": {const c=req.change; sent.push(req); const b=snap.view.board; if(c.op==="cross"||c.op==="master")b[c.op]=c.value; else b.decks[c.side][c.op]=c.value; snap.token++; return null;}
  case "log": return req.action==="crashed"&&ask.has("crash");
  case "room": return "previous";
  case "agent": return {level:"off"};
  case "agent_bridge": if(req.claim)return window.agentAsks; window.agentSays=req; return null;
  case "stage": case "obs": return {enabled:false};
  case "stem_cache": return 0;
  case "updates": return {policy:"off"};
  case "audio_devices": return [];
  case "takes": return [];
  case "asio_drivers": return new Promise(r=>setTimeout(r,+(ask.get("slow")??0),["DDJ-FLX10 ASIO"]));
  case "features": case "flags": case "labs": return {kind:"release",on:ask.has("flx")?{flx:true,asio:true}:{},list:[]};
  case "midi": return {profile:{},ports:[],settings:{},mapping:{controls:{}},check:null};
 }
 return null;
};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},transformCallback:()=>1,invoke:async(cmd,a)=>cmd==="request"?reply(a.req):null};
`;
