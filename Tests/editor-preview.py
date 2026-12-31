"""Check the real editor and key handling without a live desktop or audio output."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = """
import {createRoot} from "react-dom/client";
import {Edit} from "./src/track-editor";
const d={id:"a".repeat(64),rev:3,marks:{bpm:120,grid:0,cue:0,drop:0},length:4800000,pos:24000};
const song={id:d.id,title:"Fixture",artist:"Test",key:"4A",phrases:[]};
const snapshot={view:{board:{decks:[d]}},audio:{choice:{},running:true,separate:true},room:{role:"solo"}};
const root=createRoot(document.getElementById("app"));
window.calls=[];
window.__TAURI_INTERNALS__={invoke:async(command,{req})=>{
 if(command==="caption") return false;
 if(command==="waveform") return new Uint8Array(6000).buffer;
 if(command!=="request")throw Error(command);
 window.calls.push(req);
 if(req.cmd==="cue_listen"){
    snapshot.cue_preview=req.preview.token;
    snapshot.audition=req.preview.at;
    render();
 } else if(req.cmd==="cue_stop"){
    snapshot.cue_preview=null;
    const at=snapshot.audition+321;
    snapshot.audition=null;
    if(!window.closedEditor) render();
    return at;
 } else if(req.cmd!=="edit") throw Error(req.cmd);
}};
function render(){
 root.render(<Edit i={0} d={d} song={song} snapshot={{...snapshot}}
    updated={()=>{}} close={()=>{window.closedEditor=true;root.unmount()}} />);
}
render();
"""
with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node","-e", """
require("esbuild").buildSync({stdin:{contents:require("node:fs").readFileSync(0,"utf8"),
resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href"},
loader:{".svg":"dataurl",".vert":"text",".frag":"text"},bundle:true,outfile:process.argv[1]});
""",str(path/"test.js")],cwd=root,input=fixture,text=True,check=True)
    html=path/"index.html"
    html.write_text('<link rel="stylesheet" href="test.css"><div id="app"></div><script src="test.js"></script>')
    browser=driver.chromium.launch()
    page=browser.new_page()
    page.set_default_timeout(3000)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(html.as_uri())
    def control(name):
        return page.locator(f'[data-id="{name}"]')
    try:
        wave=control("editor-wave")
        wave.press("ArrowRight")
        assert wave.get_attribute("aria-valuenow")=="48000"
        control("new-marker").click()
        field=page.get_by_label("Marker name",exact=True)
        field.press_sequentially("a b")
        assert field.input_value()=="a b" and not page.evaluate("calls.length")
        field.fill("")
        field.press("Space")
        page.wait_for_selector('[data-id="editor-preview"][aria-pressed=true]')
        assert field.input_value()=="" and wave.get_attribute("aria-valuenow")=="48000"
        field.press("Space")
        page.wait_for_selector('[data-id="editor-preview"][aria-pressed=false]')
        assert wave.get_attribute("aria-valuenow")=="48000"
        field.press("Escape")
        page.evaluate("calls.length=0")
        page.keyboard.press("Space")
        page.wait_for_selector('[data-id="editor-preview"][aria-pressed=true]')
        preview=page.evaluate("calls[0].preview")
        assert preview["from_cursor"] and preview["at"]==48000 and preview["separate"]
        control("phrase-markers").click()
        page.keyboard.press("Space")
        page.wait_for_selector('[data-id=editor-wave][aria-valuenow="48321"]')
        control("points0").click()
        page.keyboard.press("Space")
        page.wait_for_selector('[data-id="editor-preview"][aria-pressed=true]')
        assert page.evaluate("calls[2].preview.at")==48321
        control("editor-preview").click()
        page.wait_for_function("calls.length===4")
        page.keyboard.press("Space")
        page.wait_for_function("calls.length===5")
        page.keyboard.press("Escape")
        page.wait_for_function("calls.length===6")
        assert page.evaluate("calls.map(c=>c.cmd)")==["cue_listen","cue_stop"]*3
        assert not errors,errors
        print("Editor cursor, Space, typing, marker filters, preview pause/resume and close passed")
    finally:
        if errors: print(errors)
        browser.close()
