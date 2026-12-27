"""Isolated desktop app bridge with real React controls and an in-memory Stage."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = """
import {createRoot} from "react-dom/client";
import {useEffect,useState} from "react";
import {Visuals} from "./src/visuals";
import {appAction,runAgentRequest,registerPrefs} from "./src/agent-app";
import {useLayout,prefRows} from "./src/layout";
import {openSettings} from "./src/settings-store";
import {fakeSettings} from "./Tests/fake-settings.mjs";
// The window's preferences, wired as main.tsx wires them.
function Prefs(){
 const {view,layout,preset,setPrefs}=useLayout(false);
 useEffect(()=>registerPrefs({read:()=>prefRows(layout,view,preset),write:setPrefs}),[layout,view,preset,setPrefs]);
 return <output id="zoom">{layout.zoom}</output>;
}
window.keys=[];window.dropped=[];window.changes=[];
addEventListener("keydown",e=>keys.push((e.ctrlKey?"Ctrl+":"")+(e.shiftKey?"Shift+":"")+e.key));
function Fixture(){
 const [on,set]=useState(false),[pick,choose]=useState("b"),[level,setLevel]=useState(3),[text,write]=useState("");
 const [asking,ask]=useState(true),[menu,open]=useState(false),[item,chosen]=useState("");
 return <section data-id="panel">
  <label>Loud<input type="checkbox" checked={on} onChange={e=>{set(e.target.checked);changes.push("loud")}}/></label>
  <label>Pick<select value={pick} onChange={e=>choose(e.target.value)}><option value="a">A</option><option value="b">B</option></select></label>
  <label>Level<input type="range" min="0" max="10" value={level} onChange={e=>setLevel(+e.target.value)}/></label>
  <label>Name<input value={text} onChange={e=>write(e.target.value)}/></label>
  <label>Secret<input type="password" defaultValue="hunter2"/></label>
  <label>Feed<input readOnly value="http://127.0.0.1:9/feed-token"/></label>
  <div data-agent-secret><button>Sign in</button></div>
  <button onClick={()=>changes.push("go1")}>Go</button><button onClick={()=>changes.push("go2")}>Go</button>
  <button aria-expanded={menu} onClick={()=>open(true)}>More</button>
  {menu&&<div role="menu">{["Copy","Paste"].map(x=><div role="menuitem" key={x} onClick={()=>{chosen(x);open(false)}}>{x}</div>)}</div>}
  {asking&&<div role="alertdialog" aria-label="Which grid?">
   <button onClick={()=>ask(false)}>Cancel</button>
   <button data-agent-confirm onClick={()=>{changes.push("kept");ask(false)}}>Keep BPM</button>
  </div>}
  <output id="state">{JSON.stringify({on,pick,level,text,item})}</output>
  <div draggable="true" onDragStart={e=>e.dataTransfer.setData("text/x-track","t1")}>Track one</div>
  <div data-id="deck-a" onDragOver={e=>e.preventDefault()} onDrop={e=>dropped.push(e.dataTransfer.getData("text/x-track"))}>Deck A</div>
 </section>;
}
import simple from "./src/stage-simple.json";
const inventory={layouts:{prism:{...simple,name:"prism"}},media:[],shows:{}};
let enabled=false;
window.__TAURI_INTERNALS__={invoke:async(command,{req})=>{
 if(command!=="request")throw Error(command);
 if(req.cmd==="stage"){if(req.enable)enabled=true;return {enabled};}
 if(req.cmd==="visuals"&&req.action==="list")return structuredClone(inventory);
 if(req.cmd==="visuals"&&req.action==="take"){
   if(req.expectedRevision!==0)throw Error("stale");
   return inventory.shows.simple={revision:1,layout:req.layout,fadeMs:req.fadeMs};
 }
 if(req.cmd==="agent_bridge"){
   if(req.claim)return {route:"click",input:{selector:"example"}};
   window.receipt=req;
   return;
 }
 throw Error(req.cmd);
}};
window.run=runAgentRequest;
window.act=appAction;
window.count=0;
openSettings(async (op)=>fakeSettings(op)).then(()=>createRoot(document.getElementById("app")).render(<><Visuals/><Prefs/><Fixture/>
<button data-agent="example" onClick={()=>window.count++}>Example</button>
<button disabled data-agent="blocked">Disabled</button>
<button hidden data-agent="hidden">Hidden</button>
<button data-agent="duplicate"/><button data-agent="duplicate"/>
</>));
"""
with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node","-e", """
require("esbuild").buildSync({stdin:{contents:require("node:fs").readFileSync(0,"utf8"),
resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href","import.meta.glob":"sceneFiles"},
banner:{js:"window.sceneFiles=()=>({});"},
loader:{".png":"dataurl",".svg":"dataurl",".vert":"text",".frag":"text"},bundle:true,outfile:process.argv[1]});
""",str(path/"test.js")],cwd=root,input=fixture,text=True,check=True)
    html=path/"index.html"
    html.write_text('<div id="app"></div><script src="test.js"></script>')
    browser=driver.chromium.launch(args=["--disable-gpu","--mute-audio","--disable-features=msWindowTabManagerPublic"])
    page=browser.new_page()
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(html.as_uri())
    page.wait_for_selector("[data-agent=example]")
    page.wait_for_function("async()=>!!(await act({route:'visuals'}).catch(()=>null))",timeout=3000)
    def act(route,**values):
        return page.evaluate("([route,input])=>act({route,input}).catch(e=>({error:String(e)}))",[route,values])
    assert not act("visuals")["enabled"]
    for selector in ["blocked","hidden","duplicate","*"]:
        assert "error" in act("click",selector=selector)
    page.evaluate("async()=>{await run(1);await run(1)}")
    assert page.evaluate("count===1 && receipt.result.clicked==='example'")
    scene=dict(venue="simple",name="prism",revision=0)
    assert act("scene",action="preview",**scene)["revision"]==0
    page.wait_for_function("async()=>(await act({route:'visuals'})).outputs[0].preview==='prism'",timeout=3000)
    assert act("scene",action="take",**scene)["revision"]==1
    assert "error" in act("scene",action="take",**scene)
    assert act("visuals")["outputs"][0]["program"]=="prism"
    assert not page.locator(".vjDesk:not([inert])").count()

    # Below Full only tagged buttons; at Full every control, uniquely named.
    tagged=[c["selector"] for c in act("ui",level="play")["controls"]]
    assert "example" in tagged and not any("/" in s for s in tagged), tagged
    full=act("ui",level="full")["controls"]
    names=[c["selector"] for c in full]
    assert len(names)==len(set(names)), names
    by={c["selector"]:c for c in full}
    assert "blocked" not in by, "disabled controls are not offered"
    assert by["panel/go#1"]["ambiguous"] and by["panel/go#2"]["ambiguous"], names
    assert "panel/go" not in by
    assert by["panel/loud"]["checked"] is False and by["panel/loud"]["accepts"]==[True,False]
    assert by["panel/pick"]["accepts"]==["a","b"] and by["panel/level"]["accepts"]["max"]==10
    assert by["duplicate#1"]["ambiguous"]
    assert not any("secret" in n or "sign-in" in n for n in names), names
    assert "hunter2" not in str(full)
    assert "feed-token" not in str(full), "read-only fields show no value"
    for selector in ["panel/secret","panel/sign-in"]:
        got=act("act",level="full",selector=selector,action="click")
        assert "unavailable" in got.get("error",""), got
    assert "error" in act("act",level="play",selector="panel/loud",action="set",value=True)
    # Keys reach library shortcuts (Delete, Ctrl+V): never below Full.
    for target in [{}, {"selector":"example"}]:
        got=act("act",level="play",action="key",value="Delete",**target)
        assert "Full" in got.get("error",""), got
    assert "unique" in act("act",level="full",selector="panel/go#1",action="key",value="Enter")["error"]
    def do(**values):
        return act("act",level="full",**values)
    assert do(selector="panel/loud",action="set",value=True)["checked"] is True
    assert do(selector="panel/pick",action="set",value="a")["value"]=="a"
    assert "error" in do(selector="panel/pick",action="set",value="z")
    assert do(selector="panel/level",action="set",value=7)["value"]=="7"
    assert "error" in do(selector="panel/level",action="set",value=11)
    do(selector="panel/name",action="set",value="Ho")
    assert do(selector="panel/name",action="type",value="me")["value"]=="Home"
    assert do(selector="panel/go#2",action="click")
    assert do(selector="panel/more",action="choose",value="Paste")["chosen"]=="panel/paste"
    do(action="key",value="Ctrl+Shift+K")
    do(selector="panel/track-one",action="drag",to="deck-a")
    # A "Keep…" or Cancel that changes something says so on the button.
    assert act("dialog",level="full")["buttons"]==["Cancel","Keep BPM"]
    got=act("dialog",level="full",button="keep bpm")
    assert "confirm" in got.get("error",""), got
    assert page.evaluate("!changes.includes('kept')")
    assert act("dialog",level="full",button="Keep BPM",confirm=True)=={"answered":"Keep BPM"}
    assert page.evaluate("changes.includes('kept')") and act("dialog",level="full")=={"open":False}
    state=page.evaluate("JSON.parse(document.getElementById('state').textContent)")
    assert state=={"on":True,"pick":"a","level":7,"text":"Home","item":"Paste"},state
    assert page.evaluate("changes.includes('go2') && !changes.includes('go1')")
    assert page.evaluate("keys.includes('Ctrl+Shift+K') && dropped[0]==='t1'"), page.evaluate("[keys,dropped]")
    assert page.evaluate("!keys.includes('Delete')"), "Play sent no key"
    assert "error" in do(selector="deck-a",action="drag",to="panel/track-one")
    # A window setting: checked, applied through the layout state, saved,
    # and read back; a bad value changes nothing.
    rows={r["key"]:r for r in act("prefs")["settings"]}
    assert rows["view.zoom"]["values"] and rows["view.deckCount"]["values"]==[2,4,6,8]
    assert rows["view.mode"]["type"]=="choice" and rows["view.agentMoves"]["type"]=="bool"
    got=act("prefs",set={"view.zoom":8})
    assert got["settings"]==[{**rows["view.zoom"],"value":8}], got
    assert page.inner_text("#zoom")=="8"
    page.wait_for_function("JSON.parse(localStorage['test.settings']).values['view.zoom@keyboard.stack']===8")
    assert "error" in act("prefs",set={"view.zoom":16,"view.height":9999})
    assert "error" in act("prefs",set={"view.nope":1})
    assert act("prefs",set={"view.mode":"mix"})["settings"][0]["value"]=="mix"
    # Only Full may hide agent moves; the server refuses it below Full.
    assert rows["view.agentMoves"]["level"]=="full" and rows["view.zoom"]["level"]=="play"
    assert "review" not in rows["view.preset"]["values"]
    assert "error" in act("prefs",set={"view.preset":"review"})
    # The Layout panel's own rules: locked sizes.
    act("prefs",set={"view.locked":True})
    assert "locked" in act("prefs",set={"view.height":300})["error"]
    act("prefs",set={"view.locked":False,"view.height":300})
    # A preset change and a value in one request land together.
    act("prefs",set={"view.preset":"controller","view.zoom":32})
    page.wait_for_function("JSON.parse(localStorage['test.settings']).values['view.zoom@controller.stack']===32")
    assert page.evaluate("JSON.parse(localStorage['test.settings']).values['view.zoom@keyboard.mix']")!=32
    assert not errors,errors
    browser.close()
    print("App agent preview, take, readback, stale revision, scoped selectors, every-control names, set/choose/type/key/drag and window settings passed")
