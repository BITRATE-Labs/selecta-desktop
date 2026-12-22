"""Exercise Selecta's real tag dialog with a synthetic waveform in an isolated browser."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
page_code = """
import {createRoot} from "react-dom/client";
import {TagReview} from "./src/tag-review";
import {applyTags,readTags} from "./src/local-tags";
const originals=new Map([
 ["a",{id:"a",title:"Halcyon - Spectrum (VIP)",artist:"Halcyon",meta:{Genre:"DnB",Grouping:"Neurofunk"}}],
 ["b",{id:"b",title:"Unknown",artist:""}]
]);
window.reads=0;
window.__TAURI_INTERNALS__={invoke:async(command)=>{
 if(command!=="waveform")throw Error(command);
 window.reads++;
 return new Uint8Array(Array(1024).fill([235,180,175,95]).flat()).buffer;
}};
const root=createRoot(document.getElementById("test"));
const tags=readTags(localStorage);
const tracks=[...originals.values()].map(s=>applyTags(s,tags));
root.render(<TagReview tracks={tracks} originals={originals} saved={()=>{}}
 close={()=>root.unmount()}/>);
"""

with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node", "-e", """
const fs=require("node:fs");
require("esbuild").buildSync({stdin:{contents:fs.readFileSync(0,"utf8"),
 resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href"},
 bundle:true,outfile:process.argv[1]});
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
    assert not errors, errors
    browser.close()
    print("Tag review passed: suggestions, cancel, analysis, edit, next, skip, reload, restore")
