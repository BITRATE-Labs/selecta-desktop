// An account with friends, as the service answers it, kept in the page.
// ?friends=40 sets the number, ?asked=2 the requests, ?alone=1 signs out.
import { mock } from "./fake-desk.mjs";

export const friendsDesk =
  mock +
  String.raw`
{
  const bridge=__TAURI_INTERNALS__, original=bridge.invoke;
  if(snap.room)snap.room.online=true;
  const param=(name,otherwise)=>Number(ask.get(name)??otherwise);
  const names=["Orchid","Low Tide","Mara Vale","Circuit Bend","Fernweh","Nightbus","Paper Lantern","Sable","Quiet Riot Act","Tessellate","Yarrow","A DJ with a really very long name indeed"];
  const name=i=>i<names.length?names[i]:"Guest "+(i+1);
  const day=86400000, now=Date.now();
  const person=(id,displayName,more)=>({memberId:id,displayName,about:null,vrdex:null,...more});
  const listing={code:"01ABCD",title:"Late garden",djs:2,listeners:7};
  const friend=(i)=>person("f"+i,name(i),{friendsSince:1,
    here:i===0||i===3?"playing":i===1||i===4||i===7?"online":null,
    room:i===0?listing:null, playedAt:i===2?now-3*day:i===5?now-9*day:null});
  const request=(id,displayName)=>({...person(id,displayName),requestId:"q"+id,requestedAt:now});
  const world=window.world={
    me:{memberId:"self",displayName:"Test DJ"},hidden:false,link:null,
    friends:Array.from({length:param("friends",3)},(_,i)=>friend(i)),
    incoming:Array.from({length:param("asked",0)},(_,i)=>request("in"+i,["Violet Hour","Kestrel"][i]??"Asker "+i)),
    outgoing:ask.has("sent")?[request("out","Harbour")]:[],
    met:ask.has("met")?[person("met0","Copper Line",{playedAt:now-day})]:[],
    blocked:ask.has("blocked")?[{memberId:"b0",displayName:"Somebody"}]:[]};
  const sharing=window.sharing={all:"browse",enabled:true,revision:0,version:1,turn:0,formats:["wav","aiff"],overrides:{}};
  const songsOf=(id)=>Array.from({length:240},(_,i)=>({copyId:id+"-"+i,title:"Shared cut "+(i+1),artist:name(Number(id.slice(1)))+" & "+["Ember","Coil","Drift"][i%3],durationMs:200000+i*1000,...(i%5?{bpm:170+i%8,key:(i%12+1)+"A"}:{})}));
  const vault=()=>({...sharing,overrides:undefined,friends:world.friends.map((f,i)=>{
    const override=sharing.overrides[f.memberId]??null;
    return {memberId:f.memberId,displayName:f.displayName,override,mode:override??sharing.all,
      incoming:i%4===2?"off":"browse",tracks:i%4===2?0:240,changed:1};})});
  const asked=window.asked=[];
  const signedIn=()=>!ask.has("out");
  const account=()=>signedIn()?{configured:true,member:"self",name:"Test DJ",vault:true,lab:false,pending:null,more:[],
    scopes:["friends:read","friends:write","vault:read","vault:write","library:read"]}
    :{configured:false,vault:false,lab:false,pending:null};
  const drop=(list,key,id)=>{const at=world[list].findIndex(p=>p[key]===id);if(at<0)throw "This is no longer available on Selecta.";return world[list].splice(at,1)[0];};
  const answers={
    friends:()=>{}, friend_here:()=>({vault:vault()}),
    friend_appear:r=>{world.hidden=r.hidden}, friend_link:()=>{world.link="CODE12345678"},
    friend_add:({args:{text,memberId}})=>{
      if(!text){const p=world.met.some(p=>p.memberId===memberId)?drop("met","memberId",memberId):{displayName:"Copper Line"};world.outgoing.push(request(memberId,p.displayName));return {added:{displayName:p.displayName,state:"sent"}};}
      if(/^echo$/i.test(text)&&!memberId)return {choices:[person("e1","Echo",{about:"Techno, Lisbon"}),person("e2","Echo",{about:"Jungle and breaks"})]};
      if(/^nobody/i.test(text))return {choices:[]};
      world.outgoing.push(request(memberId??"new",text.trim()));
      return {added:{displayName:text.trim(),state:"sent"}};},
    friend_accept:r=>{const p=drop("incoming","requestId",r.requestId);world.friends.push(person(p.memberId,p.displayName,{friendsSince:now,here:"online",room:null,playedAt:null}));},
    friend_decline:r=>void drop("incoming","requestId",r.requestId),
    friend_cancel:r=>void drop("outgoing","requestId",r.requestId),
    friend_remove:r=>void drop("friends","memberId",r.memberId),
    friend_block:r=>{const p=drop("friends","memberId",r.memberId);world.blocked.push({memberId:p.memberId,displayName:p.displayName});},
    friend_unblock:r=>void drop("blocked","memberId",r.memberId)};
  bridge.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(cmd!=="request"||!["selecta","selecta_vault"].includes(r.cmd))return original(cmd,a);
    if(r.cmd==="selecta_vault")return r.op==="plan"
      ?{whole:false,paused:true,uploads:[],downloads:[],playlists:[]}:{complete:true,folders:[],running:false,transfers:[]};
    if(["session","account"].includes(r.op))return account();
    if(r.op.startsWith("friend"))asked.push(structuredClone(r));
    if(r.op.startsWith("friend")&&(window.offline||window.refuse===r.op))throw "Selecta is busy. Try again in a moment.";
    if(answers[r.op]){const said=answers[r.op](r)??{};return structuredClone({...world,...said});}
    if(r.op==="friend_vault_state")return vault();
    if(r.op==="friend_vault_set"){const c=r.args.change;sharing.revision++;
      if("stop" in c){sharing.all="off";sharing.enabled=false;}
      else if("all" in c){sharing.all=c.all;sharing.enabled=c.all!=="off";}
      else if(c.mode===null)delete sharing.overrides[c.memberId];else sharing.overrides[c.memberId]=c.mode;
      return vault();}
    if(r.op==="friend_vault_list"){const all=songsOf(r.args.ownerId),at=Number(r.args.cursor??0);
      return {tracks:all.slice(at,at+100),cursor:at+100<all.length?String(at+100):null};}
    if(r.op==="friend_vault_match")return r.args.references.map(()=>r.args.ownerId==="f0"?"copy":null);
    if(r.op==="friend_vault_play"){window.played=r;return {...songs[0],id:"b".repeat(64),remote:false};}
    if(r.op==="friend_room_played")return window.met??{memberId:"together",displayName:"Copper Line",state:"new"};
    if(r.op==="friend_vault_tracks")return {version:1,turn:0,skipped:[]};
    if(r.op==="friend_room_list")return [];
    if(r.op==="friend_room_identify")return {memberId:"room2",displayName:"Friend",state:"new"};
    if(r.op.startsWith("friend_"))return null;
    if(["list","groups"].includes(r.op))return {page:[],isDone:true};
    return original(cmd,a);
  };
}
`;
