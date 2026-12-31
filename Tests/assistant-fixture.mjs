import { mock } from "./fake-desk.mjs";

export const scene =
  mock +
  `
{
  const bridge=window.__TAURI_INTERNALS__,original=bridge.invoke;
  const member=ask.get("member")??"test-owner";
  // Most checks review each action. ?defaults starts like a new member.
  for(const [key,value] of [["control",ask.get("control")??"ask"],["audio","ask"]]){
    const name="selecta-assistant-"+key+"-v1:"+member;
    if(!ask.has("defaults")&&localStorage.getItem(name)==null)localStorage.setItem(name,value);
  }
  window.granted=!ask.has("denied");
  window.audit=[];
  window.turn=[];
  window.asked=[];
  window.writes=[];
  window.next=(...steps)=>turn.splice(0,turn.length,...steps);
  window.tool=(tool,args)=>({tool,args});
  window.final=(reply,tracks=[])=>({reply,tracks});
  window.lastRow=()=>document.querySelector(".askExchange:last-of-type")?.textContent;
  window.fill=(selector,text)=>{
    const input=document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,text);
    input.dispatchEvent(new Event("input",{bubbles:true}));
  };
  window.report=(selector)=>document.querySelector(selector)?.getBoundingClientRect().toJSON();
  snap.view.board.decks.forEach(d=>d.owner="solo");
  songs[0].title="Calibration One";
  songs[1].title="Calibration Two";
  songs[1].artist="A second test artist";
  catalog.private_tracks=[songs[2].id];
  songs[2].title="Should stay local";
  if(ask.has("stage")){
    snap.room.online=true;
    songs[3].title="Calibration Three";
    snap.view.board.decks.forEach(d=>Object.assign(d,{id:blank,length:0,playing:false,pos:0}));
  }
  if(ask.has("review")){
    const t=songs[0];
    t.phrases.push({at:125*48000,kind:"break",origin:"manual"});
    catalog.local[t.id]={phrases:t.phrases.map(replacement=>({replacement})),primary_drop:t.primary_drop,phrase_anchor:t.primary_drop};
  }
  window.setting=true;
  const file=id=>songs.find(t=>t.id===id);
  window.showFile=(id)=>{const t=file(id);return {deck:{...deck(0),id,marks:t.marks,length:14400000},phrases:t.phrases,primary_drop:t.primary_drop}};
  bridge.invoke=async(cmd,a)=>{
    if(cmd!=="request")return original(cmd,a);
    const req=a.req;
    if(req.cmd==="selecta"){
      audit.push(req.op);
      if(req.op==="session"||req.op==="account")return {configured:true,stays:true,pending:null,member,vault:false,lab:false,scopes:ask.has("ordinary")?[]:["agent:chat"]};
      if(req.member!==member)throw Error("Wrong member");
      if(req.op==="assistant_access")return {enabled:granted};
      if(!granted)return {enabled:false};
      if(req.op==="assistant_settings")return [{key:"smart_load",label:"Smart deck loading",value:setting,type:"bool",section:"decks"}];
      if(req.op==="assistant_setting"){
        if(req.before!==setting||!req.approved)throw Error("Wrong previous value");
        writes.push(req);setting=req.value;return {value:setting};
      }
      if(req.op==="assistant_moves"){
        writes.push(req);
        for(const action of req.actions){
          const d=snap.view.board.decks[action.side];
          if(!req.approved||d.id!==action.id||d.rev!==action.rev)throw Error("Stale edit");
          if(action.op==="seek")d.pos=action.value;
          if(action.op==="align_point"||action.op==="play")d.playing=true;
          if(action.op==="pause")d.playing=false;
        }
        snap.token++;
        return {ok:true};
      }
      if(req.op==="assistant_step"){
        asked.push({context:JSON.parse(req.context),clips:req.clips,approved:req.approved});
        const result=turn.shift();
        if(result==="wait")return new Promise(resolve=>window.respond=resolve);
        if(!result)throw Error("No reply");
        return result;
      }
    }
    if(req.cmd==="control"&&req.change.op==="select"){
      writes.push(req);
      const {side,id,empty_only}=req.change;
      const d=snap.view.board.decks[side];
      if(empty_only&&d.id!==blank)throw Error("Deck in use");
      Object.assign(d,{id,rev:d.rev+1,marks:file(id).marks,length:14400000,pos:0});
      snap.token++;
      return null;
    }
    if(req.cmd==="play_all"){
      writes.push(req);
      for(const [side,id,rev] of req.decks){
        const d=snap.view.board.decks[side];
        if(d.id!==id||d.rev!==rev) throw Error("Stale start");
        d.playing=true;
      }
      snap.token++;
      return null;
    }
    if(req.cmd==="analysis"&&req.library)return structuredClone(showFile(req.id));
    if(req.cmd==="cues" && req.library && req.action==="phrases"){
      writes.push(req);
      const t=file(req.id);
      catalog.local[t.id]={...catalog.local[t.id],phrases:req.phrases,primary_drop:req.primary_drop,phrase_anchor:req.phrase_anchor};
      t.phrases=req.phrases.flatMap(edit=>edit.replacement?[edit.replacement]:[]).sort((a,b)=>a.at-b.at);
      t.primary_drop=req.primary_drop;
      if(req.primary_drop!=null)t.marks={...t.marks,drop:req.primary_drop};
      snap.token++;
      return null;
    }
    if(req.cmd==="playlist"&&req.action!=="own"){
      writes.push(req);
      if(req.action==="create")catalog.playlists.push({key:"mine-99",name:req.name,folder:[],ids:req.ids});
      if(req.action==="remove_rows")for(const [i] of req.rows)catalog.playlists.find(l=>l.key===req.key).ids.splice(i,1);
      return {};
    }
    return original(cmd,a);
  };
}
`;

export function chatControls({ e, navigate, until }) {
  const q = (selector) =>
    "document.querySelector(" + JSON.stringify(selector) + ")";
  const click = (selector) => e(q(selector) + ".click()");
  const send = async (question, steps) => {
    await e(
      `next(${steps});fill(".askPanel form textarea",${JSON.stringify(question)})`,
    );
    await until('!!document.querySelector(".askPanel form button:enabled")');
    await click(".askPanel form button");
  };
  const done = async (answer) =>
    until(`lastRow()?.includes(${JSON.stringify(answer)})`);
  const toggle = "[data-id=assistant]";
  const confirm = "[data-id=assistant-approve]";
  async function boot(query) {
    await navigate("library=60&" + query);
    await until(
      'typeof audit!=="undefined"&&audit.includes("session")&&!!document.querySelector(".deck")',
    );
  }
  async function open() {
    await until("!!" + q(toggle));
    await click(toggle);
    await until('!!document.querySelector(".askPanel form")');
  }
  // Through the real page, which opens at Ask's own row.
  const option = (id) => q('dialog [data-id="' + id + '"]');
  async function settings(change) {
    await click("[data-id=assistant-settings]");
    await until("!!" + option("assistant-control"));
    if (change) await e(option(change) + ".click()");
    const read = await e(
      `({mode:${q("dialog [data-id=assistant-control] [aria-checked=true]")}?.dataset.id.slice(15),audio:${option("assistant-audio")}.checked})`,
    );
    await e(option("settings-back") + ".click()");
    await until("!" + option("assistant-control"));
    return read;
  }
  const choose = async (mode) => {
    const now = await settings("assistant-mode-" + mode);
    if (now.mode !== mode) throw Error("Mode is " + now.mode);
  };
  return {
    q,
    click,
    send,
    done,
    toggle,
    confirm,
    boot,
    open,
    settings,
    choose,
  };
}
