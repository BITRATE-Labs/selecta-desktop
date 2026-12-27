"""Exercise Selecta's real tag dialog with a synthetic waveform in an isolated browser."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
page_code = """
import {createRoot} from "react-dom/client";
import {TrackOptions} from "./src/library-parts";
import "./src/style.css";
import "./src/library.css";
import {TagReview,OpenTags} from "./src/tag-review";
import {applyTags,readTags} from "./src/local-tags";
const originals=new Map([
 ["a",{id:"a",key:"F",title:"Halcyon - Spectrum (VIP)",artist:"Halcyon",meta:{Genre:"DnB",Grouping:"Neurofunk"}}],
 ["b",{id:"b",title:"Unknown",artist:""}]
]);
window.reads=0;
window.__TAURI_INTERNALS__={invoke:async(command)=>{
 if(command!=="waveform")throw Error(command);
 window.reads++;
 return new Uint8Array([...Array(1024).fill([235,180,175,95]).flat(),...Array(2048).fill(128)]).buffer;
}};
const root=createRoot(document.getElementById("test"));
const tags=readTags(localStorage);
const tracks=[...originals.values()].map(s=>applyTags(s,tags));
function edit(selection){root.render(<TagReview tracks={selection} originals={originals} saved={()=>{}}
 close={()=>root.unmount()}/>);}
if(location.hash==="#menu"){
 const list={key:"mine",name:"Friday",ids:["a"],folder:[]};
 root.render(<OpenTags.Provider value={edit}><TrackOptions song={tracks[0]} at={{x:innerWidth-5,y:innerHeight-5}}
  lib={{catalog:{playlists:[list]}}} close={()=>{}} source="mine" occurrence={0} can={[true,true,true,true]}/></OpenTags.Provider>);
}else edit(tracks);
"""

with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node", "-e", """
const fs=require("node:fs");
// Vite builds the voice gate as a worker. Nothing here opens a microphone.
const worker={name:"worker",setup(b){
 b.onResolve({filter:/\\?worker&url$/},({path})=>({path,namespace:"worker"}));
 b.onLoad({filter:/./,namespace:"worker"},()=>({contents:'export default ""'}))}};
require("esbuild").build({plugins:[worker],stdin:{contents:fs.readFileSync(0,"utf8"),
 resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href"},
 loader:{".svg":"dataurl"},bundle:true,outfile:process.argv[1]}).catch(()=>process.exit(1));
""", str(path / "test.js")], cwd=root, input=page_code, text=True, check=True)
    html = path / "index.html"
    html.write_text('<div id="test"></div><link rel="stylesheet" href="test.css"><script src="test.js"></script>')
    browser = driver.chromium.launch()
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(3000)
    page.goto(html.as_uri())
    title = page.get_by_label("Title", exact=True)
    genre = page.get_by_label("Genres")
    energy = page.get_by_role("combobox")
    def press(name):
        page.get_by_role("button", name=name, exact=True).click()
    expect(title).to_have_value("Spectrum (VIP)")
    expect(genre).to_have_value("DnB; Neurofunk")
    assert page.evaluate("window.reads") == 0
    title.fill("Do not save")
    page.keyboard.press("Escape")
    page.reload()
    expect(title).to_have_value("Spectrum (VIP)")
    press("Analyze waveform")
    expect(energy).not_to_have_value("0")
    assert page.evaluate("window.reads") == 1
    energy.select_option("3")
    title.fill("Spectrum (VIP Edit)")
    press("Save & next")
    expect(title).to_have_value("Unknown")
    expect(energy).to_have_value("0")
    press("Skip")
    page.reload()
    expect(title).to_have_value("Spectrum (VIP Edit)")
    expect(energy).to_have_value("3")
    expect(genre).to_have_value("DnB; Neurofunk")
    press("Restore original")
    expect(title).to_have_value("Unknown")
    page.reload()
    expect(energy).to_have_value("0")
    expect(page.get_by_text("Halcyon / Halcyon - Spectrum (VIP)",exact=True)).to_be_visible()
    page.goto(html.as_uri()+"#menu")
    page.reload()
    picker=page.get_by_role("button",name="Add to playlists")
    picker.hover()
    search=page.get_by_role("searchbox")
    expect(search).to_be_visible()
    assert search.bounding_box()["x"] < picker.bounding_box()["x"]
    search.fill("Friday")
    expect(page.locator("[data-add]")).to_be_visible()
    page.keyboard.press("Escape")
    expect(search).not_to_be_visible()
    page.get_by_role("button",name="Edit track info").click()
    expect(title).to_have_value("Halcyon - Spectrum (VIP)")
    expect(genre).to_have_value("DnB")
    page.get_by_role("button",name="Switch to 4A").click()
    title.press("Enter")
    expect(title).not_to_be_visible()
    assert page.evaluate("JSON.parse(localStorage.getItem('selecta-track-tags-v1'))") == [["a", {"key":"4A"}]]
    assert not errors, errors
    browser.close()
    print("Tag review passed: suggestions, cancel, analysis, edit, next, skip, reload, restore")
