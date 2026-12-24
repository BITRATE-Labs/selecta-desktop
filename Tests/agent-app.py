"""Isolated desktop app bridge with real React controls and an in-memory Stage."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = """
import {createRoot} from "react-dom/client";
import {Visuals} from "./src/visuals";
import {appAction,runAgentRequest} from "./src/agent-app";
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
createRoot(document.getElementById("app")).render(<><Visuals/>
<button data-agent="example" onClick={()=>window.count++}>Example</button>
<button disabled data-agent="blocked">Disabled</button>
<button hidden data-agent="hidden">Hidden</button>
<button data-agent="duplicate"/><button data-agent="duplicate"/>
</>);
"""
with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node","-e", """
require("esbuild").buildSync({stdin:{contents:require("node:fs").readFileSync(0,"utf8"),
resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href"},
loader:{".svg":"dataurl",".vert":"text",".frag":"text"},bundle:true,outfile:process.argv[1]});
""",str(path/"test.js")],cwd=root,input=fixture,text=True,check=True)
    html=path/"index.html"
    html.write_text('<div id="app"></div><script src="test.js"></script>')
    browser=driver.chromium.launch()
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
    assert not errors,errors
    browser.close()
    print("App agent preview, take, readback, stale revision and scoped selectors passed")
