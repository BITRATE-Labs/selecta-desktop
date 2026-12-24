"""Exercise the desktop package dialog without reading files or opening a picker."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = """
import {createRoot} from "react-dom/client";
import {PlaylistExport} from "./src/playlist-export";
import "./src/style.css";
window.__TAURI_INTERNALS__={invoke:(command,{req})=>{
  if (req.cmd==="log") return Promise.resolve();
  if(command!=="request" || req.cmd!=="playlist_export") throw Error(req.cmd);
  window.choice=req;
  return new Promise((resolve,reject)=>{ window.finish=resolve; window.fail=reject; });
}};
window.addEventListener("notice", e=>window.notice=e.detail);
const root=createRoot(document.getElementById("app"));
const list={name:"Travel",key:"mine-123",ids:["local","local","provider","missing"]};
window.show=(linked)=>root.render(<PlaylistExport list={list} close={()=>root.render(null)}
  copy={linked ? ()=>window.copied=true : undefined} />);
window.show(false);
"""
with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node","-e", """
require("esbuild").buildSync({stdin:{contents:require("node:fs").readFileSync(0,"utf8"),
resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href"},
loader:{".svg":"dataurl",".vert":"text",".frag":"text"},bundle:true,outfile:process.argv[1]});
""", str(path / "test.js")], cwd=root, input=fixture, text=True, check=True)
    html = path / "index.html"
    html.write_text('<link rel="stylesheet" href="test.css"><div id="app"></div><script src="test.js"></script>')
    browser = driver.chromium.launch()
    page = browser.new_page()
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(html.as_uri())
    audio, analysis = (
        page.get_by_label("Include audio files"), page.get_by_label("Include analysis")
    )
    assert audio.is_checked() and analysis.is_checked()
    save = page.locator("[data-id=export-playlist-save]")
    for files, marks in [(True,False), (False,False), (False,True), (True,True)]:
        audio.set_checked(files)
        analysis.set_checked(marks)
        save.click()
        assert page.evaluate("choice.key") == "mine-123"
        assert page.evaluate("choice.audio") == files
        assert page.evaluate("choice.analysis") == marks
        assert audio.is_disabled() and analysis.is_disabled()
        assert page.get_by_role("progressbar").is_visible()
        page.evaluate("finish(null)")
        save.wait_for()
    save.click()
    page.evaluate("fail('Disk full')")
    assert page.get_by_role("alert").inner_text() == "Disk full"
    result = dict(name="Travel",path="Travel.selecta",rows=4,files=1,references=1,missing=1,analysis=1)
    save.click()
    page.evaluate("(data)=>finish(data)", result)
    text = page.get_by_role("status").inner_text()
    assert all(s in text for s in ["4 tracks","1 audio file","1 provider link","1 track missing audio"])
    assert "Travel.selecta" in page.get_by_role("dialog").inner_text()
    page.reload()
    save.click()
    page.get_by_role("button",name="Run in background").click()
    page.evaluate("(data)=>finish(data)",result)
    page.wait_for_function("window.notice?.includes('1 track missing audio')")
    page.evaluate("show(true)")
    page.get_by_role("button",name="Copy to my playlists").click()
    assert page.evaluate("window.copied && !document.querySelector('progress')")
    assert not errors, errors
    browser.close()
    print("Playlist export options, cancel, retry, omissions and background completion passed")
