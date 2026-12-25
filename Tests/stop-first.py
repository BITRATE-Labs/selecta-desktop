"""Answer the real stop-first prompts by keyboard, mouse and agent, against a small fake desk.

Pass a folder to save a picture of each prompt."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import sys
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
shots = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
fixture = """
import {createRoot} from "react-dom/client";
import "./src/style.css";
import "./src/midi-learn.css";
import {LearnDecks} from "./src/midi-learn";
import {AudioSetup,Learn,Takes} from "./src/panels";
import {ControllerAudio} from "./src/controller-audio";
import {Diagnostics} from "./src/diagnostics";
import {RoomSetup} from "./src/session";
import {appAction} from "./src/agent-app";
import {loadFeatures} from "./src/flags";
window.act=appAction;
const deck=(playing,owner)=>({id:"a".repeat(64),rev:1,starts:1,length:4800000,pos:9,playing,owner,marks:{bpm:120,grid:0,cue:0,drop:0}});
const root=createRoot(document.getElementById("app"));
let s,scene,refuses;
const own=()=>s.view.board.decks.some(d=>d.playing&&(s.room?.role==="solo"||d.owner===s.room?.role))||(s.room?.role==="solo"&&!!s.view.board.sampler.mask);
const ready=()=>{
 if(s.review)throw "Go back to the decks first. A review is read-only";
 if(s.audio.local.mic)throw "Turn off your microphone and line inputs first. Testing a controller mutes them";
 if(own()||refuses)throw "Stop the decks first";
};
const midi=()=>({pinned:false,check:s.check??null,settings:{automatic:true,feedback:true,ticks:3600,invert:[]},profile:{model:"FLX4",turn:s.turn??null,device:"DDJ-FLX4",lights:true,stopped:false,notice:"",last:""},ports:[{id:"p",label:"DDJ-FLX4"}],mapping:{controls:{}}});
const map={session:{ticket:1,target:"",source:"",listening:false},ports:[{id:"p",label:"DDJ-FLX4"}],bindings:{},factory:{},flx:["p"]};
const report=()=>({build:{app:"0.7.12",network:{major:2,minor:7}},audio:{driver:"WASAPI",running:true,output_hz:48000,last_block_frames:480,cue_isolated:true},midi:{inputs:1,learned:0,model:"FLX4",listening:!!s.listening,messages:0,delayed_resets:0,events:[]},session:{kind:s.review?"review":"solo",playing:0},usage_enabled:false,controls:{active:false,hits:[]}});
window.__TAURI_INTERNALS__={invoke:async(command,{req}={})=>{
 if(command!=="request")throw command;
 const {cmd,action}=req;
 if(cmd==="features")return {kind:"release",on:{flx:true,asio:true},list:[]};
 if(!["log","midi","takes","audio_devices","asio_drivers","agent"].includes(cmd)&&action!=="status")window.calls.push(req);
 if(cmd==="binding"){if(action==="open")ready();return structuredClone(map);}
 if(cmd==="midi")return midi();
 if(cmd==="midi_check"&&action==="start"){ready();window.checked=true;return;}
 if(cmd==="calibrate"&&action==="start"){ready();window.turned=true;return;}
 if(cmd==="diagnostics"){if(action==="listen"){ready();s={...s,listening:true};}return report();}
 if(cmd==="control"){
  // The room agrees a moment later.
  setTimeout(()=>{
   const b=s.view.board,{op,side}=req.change;
   s={...s,view:{...s.view,board:{...b,sampler:op==="sample"?{mask:0}:b.sampler,decks:b.decks.map((d,i)=>op==="pause"&&i===side?{...d,playing:false}:d)}}};
   draw();
  },150);
  return;
 }
 if(cmd==="local_audio"){s={...s,audio:{...s.audio,local:{...s.audio.local,mic:0}}};draw();return;}
 if(cmd==="stop"){const name=s.recordings.active;s={...s,record:undefined,recordings:{...s.recordings,active:null}};draw();return name;}
 if(cmd==="audio"){
  const {microphone,asio:a}=req.choice;
  if((microphone||a?.mic!=null)&&s.record&&!s.recordings.automatic)throw "Finish your recording first. It will be saved in Recordings";
  if(a){s={...s,audio:{...s.audio,choice:req.choice}};draw();}
  return;
 }
 if(cmd==="offline"){s={...s,review:undefined};draw();return;}
 if(cmd==="takes")return [{name:"take-1766600000000-aaaa",folder:"D:/Sets",info:{frames:48000*1800,actor:"solo",wav:true,replay:true},favorite:null}];
 if(cmd==="audio_devices")return [];
 if(cmd==="asio_drivers")return [asio.driver,"DDJ-FLX4 ASIO"];
 if(cmd==="asio_inspect")return {...asio,driver:req.name};
 return null;
}};
window.start=(name,x={})=>{
 window.calls=[];window.closes=0;window.opened=[];refuses=x.refuses;window.checked=window.turned=false;
 scene=name;
 const role=x.room?"dj-1":"solo";
 const person=(role,name)=>({role,name,access:role==="dj-1"?"owner":"member",live:true,connected:true,build:{app:"0.7.12",network:{major:2,minor:7}},rtt_ms:20});
 s={token:1,view:{board:{decks:x.decks??[deck(true,role),deck(true,x.room?"dj-2":role),deck(false,null),deck(false,null)],sampler:{mask:x.pads?1:0}},phones:{cue:[]},levels:{}},
  room:{role,online:true,invite:"",group:x.room?{ended:null,network:{major:2,minor:7},ballot:null,people:[person("dj-1","You"),person("dj-2","Ana")],timing:{leader:"dj-2",generation:1,proposal:null},settings:{open_control:true,listing:null,listed:""},decks:[],samples:[],transfers:[],phase:""}:null},
  record:x.record?[48000*754,true,true,false,0]:undefined,
  recordings:{automatic:x.record==="auto",active:x.record?"take-1766700000000-bbbb":null,folder:"D:/Sets",custom:false,free:2**38,active_free:2**38,stopped:null},
  audio:{running:true,separate:true,devices:[{name:"Speakers",channels:2}],microphones:["Studio mic"],choice:{main:"",phones:"",pair:0,microphone:x.mic?"Studio mic":undefined},local:{mic:x.mic?1:0,input:[0,0,0,0],line:[]},error:""},
  review:x.review?{cursor:0}:undefined,controller:name==="popup"?"FLX4":null,midi:{},learning:null,importing:{}};
 if(x.quiet)s.view.board.decks=s.view.board.decks.map(d=>({...d,playing:false}));
 if(x.empty)s.view.board.decks=s.view.board.decks.map(()=>({...deck(false,null),length:0}));
 n++;draw();
};
window.features=loadFeatures;
const asio={driver:"Virtual ASIO",version:1,rate:48000,preferred:256,min:256,max:256,step:0,inputs:["In 1","In 2","In 3"],outputs:["Out 1","Out 2"]};
let n=0;
function draw(){
 const p={key:n,s,back:()=>window.calls.push({cmd:"left review"}),close:()=>{window.closes++;root.render(null);}};
 const {key,...rest}=p;
 root.render(scene==="map"?<LearnDecks key={key} {...rest} settings={()=>{}}/>
  :scene==="controllers"?<Learn key={key} {...rest} choose={()=>{}}/>
  :scene==="diagnostics"?<Diagnostics key={key} {...rest}/>
  :scene==="audio"?<AudioSetup key={key} {...rest} initial="devices"/>
  :scene==="popup"?<ControllerAudio key={key} s={s} ready blocked={false} settle={()=>{}}/>
  :scene==="takes"?<Takes key={key} {...rest} performance={false} setPerformance={()=>{}} open={async k=>{window.opened.push(k)}}/>
  :<RoomSetup key={key} {...rest} lib={{songs:[],qa:"room-one"}}/>);
}
"""
with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node", "-e", """
require("esbuild").buildSync({stdin:{contents:require("node:fs").readFileSync(0,"utf8"),
resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href","import.meta.env":"{}"},
loader:{".svg":"dataurl",".vert":"text",".frag":"text",".woff2":"dataurl"},bundle:true,outfile:process.argv[1]});
""", str(path / "test.js")], cwd=root, input=fixture, text=True, check=True, encoding="utf8")
    html = path / "index.html"
    html.write_text('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="test.css"><div id="app"></div><script src="test.js"></script>')
    browser = driver.chromium.launch()
    page = browser.new_page(viewport={"width": 1100, "height": 720})
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda e: (errors.append(str(e)), print("PAGE", e)))
    page.goto(html.as_uri())

    page.evaluate("window.calls=[];features()")

    def start(name, **x):
        page.evaluate("([name,x])=>start(name,x)", [name, x])

    def prompt(title, picture=None):
        page.wait_for_selector(f'dialog[aria-label="{title}"]')
        # The safe answer has the focus, so Enter never stops the music.
        assert page.evaluate("document.activeElement.dataset.id") == "stop-keep"
        text = page.locator("[data-id=stop-first]").inner_text()
        assert not any(w in text.lower() for w in ("reset", "discard", "session"))
        shot(picture)
        return text

    def shot(picture):
        if shots and picture:
            page.screenshot(path=shots / f"stop-first-{picture}.png")

    def calls(*names):
        return page.evaluate("names=>calls.filter(c=>names.includes(c.cmd))", list(names))

    def paused():
        return [c["change"]["side"] for c in calls("control") if c["change"]["op"] == "pause"]

    def agent(route, **values):
        return page.evaluate("([route,input])=>act({route,input})", [route, values])

    def listed(level="full"):
        """The answers an agent can press in the open question."""
        names = [c["selector"] for c in agent("ui", level=level)["controls"]]
        return [n for n in names if n.startswith(("stop-decks.", "host.", "review."))]

    mapped = 'dialog.mapDesk[open] [data-id="learn-source"]'
    mapping = "Stop the decks to map your controller?"
    # A recording alone asks nothing, and is left alone.
    start("map", quiet=True, record="auto")
    page.wait_for_selector(mapped)
    assert not page.locator("[data-id=stop-first]").count() and not calls("stop")

    # Playing: Enter keeps playing. Nothing is touched.
    start("map", record="auto")
    assert "Selecta keeps recording your set" in prompt(mapping, "map-playing")
    page.keyboard.press("Enter")
    page.wait_for_function("closes===1")
    assert not paused()
    start("map", record="auto")
    prompt(mapping)
    page.keyboard.press("Escape")
    page.wait_for_function("closes===1")
    assert not paused()
    # Tab and Enter stop the decks and pads, then mapping opens by itself.
    start("map", record="auto", pads=True)
    prompt(mapping)
    page.keyboard.press("Tab")
    page.keyboard.press("Enter")
    page.wait_for_selector(mapped)
    assert paused() == [0, 1] and not calls("stop")
    assert any(c["change"]["op"] == "sample" for c in calls("control"))
    shot("map-after")

    # In a room only this DJ's deck stops. An agent sees and answers the same prompt.
    start("map", room=True, record="auto")
    assert "Only your decks stop" in prompt(mapping, "map-room")
    assert listed("play") == ["stop-decks.keep", "stop-decks.go"]
    agent("click", selector="stop-decks.go", level="play")
    page.wait_for_selector(mapped)
    assert paused() == [0] and not calls("offline")

    # Something else kept playing: ask again rather than wait forever.
    start("map", refuses=True)
    prompt(mapping)
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector("[data-id=stop-first]", state="detached")
    prompt(mapping)

    # Inputs and a review.
    start("map", quiet=True, mic=True)
    prompt("Turn off your live inputs to map your controller?", "map-mic")
    # An agent sees the question but can't switch the DJ's inputs, even at Full.
    assert listed() == ["stop-decks.keep"]
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector(mapped)
    # Music and a live input are one question. Keeping either changes nothing.
    start("map", mic=True, record="mine")
    text = prompt(mapping, "map-playing-mic")
    assert "also goes silent" in text and "the recording you started keeps going" in text
    page.keyboard.press("Escape")
    page.wait_for_function("closes===1")
    assert not paused() and not calls("local_audio")
    start("map", mic=True)
    prompt(mapping)
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector(mapped)
    assert paused() == [0, 1] and calls("local_audio") and not page.locator("[data-id=stop-first]").count()
    start("map", quiet=True, review=True)
    prompt("Go back to the decks to map your controller?", "map-review")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector(mapped)
    assert [c["cmd"] for c in calls("offline", "left review")] == ["offline", "left review"]

    # Checks, a measured turn and Diagnostics.
    start("controllers", record="auto")
    page.locator("[data-id=check-start]").click()
    prompt("Stop the decks to check your controller?", "check")
    page.keyboard.press("Escape")
    page.wait_for_selector("[data-id=stop-first]", state="detached")
    assert page.evaluate("closes===0 && !checked")
    page.locator("[data-id=check-start]").click()
    prompt("Stop the decks to check your controller?")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_function("checked")
    start("controllers")
    page.locator("summary", has_text="jog").first.click()
    page.locator("[data-id=flx-measure]").click()
    prompt("Stop the decks to measure a turn?")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_function("turned")
    start("diagnostics", record="auto")
    page.locator("[data-id=diagnostic-listen]").click()
    prompt("Stop the decks to test your controller?", "diagnostics")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector("[data-id=diagnostic-stop]")

    # A microphone: automatic needs no question, yours does.
    mic = page.locator("[data-id=wasapi-mic]")
    start("audio", record="auto")
    mic.select_option("Studio mic")
    page.wait_for_function("calls.some(c=>c.cmd==='audio')")
    assert not page.locator("[data-id=stop-first]").count()
    shot("microphone-automatic")
    start("audio", record="mine")
    mic.select_option("Studio mic")
    assert "saved in Recordings" in prompt("Finish the recording you started?", "microphone")
    page.locator("[data-id=stop-keep]").click()
    page.wait_for_function("document.querySelector('[data-id=wasapi-mic]').value===''")
    assert not calls("stop")
    mic.select_option("Studio mic")
    prompt("Finish the recording you started?")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_function("calls.filter(c=>c.cmd==='audio').length===3")

    # The ASIO tab does the same, and says why when it can't.
    def asio(**x):
        start("audio", **x)
        page.locator("[data-id=audio-driver]").select_option("Virtual ASIO")
        page.locator("[data-id=asio-inputs] summary").click()

    start("audio")
    page.locator("[data-id=audio-driver]").select_option("Virtual ASIO")
    prompt("Stop the decks to switch audio?", "asio-playing")
    assert listed("play") == ["stop-decks.keep", "stop-decks.go"]
    page.keyboard.press("Enter")
    page.wait_for_selector("[data-id=stop-first]", state="detached")
    assert not paused() and not calls("audio")
    page.locator("[data-id=audio-driver]").select_option("Virtual ASIO")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector("[data-id=asio-apply]")
    assert paused() == [0, 1]
    # The popup when a controller connects asks the same way.
    page.evaluate("localStorage.setItem('selecta.asio.connect.v1.FLX4','always')")
    for x, answers in [({"mic": True}, ["stop-decks.keep"]),
                       ({"record": "mine"}, ["stop-decks.keep", "host.stop-decks.go"]),
                       ({"record": "auto"}, ["stop-decks.keep", "stop-decks.go"])]:
        start("popup", **x)
        page.locator('.audioNotice[aria-label="Stop the decks to switch audio?"]').wait_for()
        assert listed() == answers, x
    shot("popup-playing")
    agent("click", selector="stop-decks.go", level="play")
    page.wait_for_function("calls.some(c=>c.cmd==='audio')")
    assert paused() == [0, 1] and calls("audio")[0]["choice"]["asio"]["device"]["driver"] == "DDJ-FLX4 ASIO"
    asio(record="auto", quiet=True)
    page.locator("[data-id=asio-mic]").select_option("2")
    shot("asio-automatic")
    page.locator("[data-id=asio-apply]").click()
    page.wait_for_function("closes===1")
    assert calls("audio")[1]["choice"]["asio"]["mic"] == 2
    asio(record="mine", quiet=True)
    page.locator("[data-id=asio-mic]").select_option("2")
    page.locator("[data-id=asio-apply]").click()
    prompt("Finish the recording you started?", "asio-mine")
    # Finishing the DJ's recording needs Full, which the desk reads from the name.
    assert listed() == ["stop-decks.keep", "host.stop-decks.go"]
    assert listed("play") == ["stop-decks.keep"]
    page.locator("[data-id=stop-keep]").click()
    page.wait_for_function("!document.querySelector('[data-id=asio-apply]').matches(':disabled')")
    assert page.locator("[data-id=asio-mic]").input_value() == "2"
    page.locator("[data-id=asio-apply]").click()
    page.locator("[data-id=stop-go]").click()
    page.wait_for_function("closes===1")
    asio(room=True, quiet=True)
    page.get_by_text("Line and mic inputs can’t be used in a room.").wait_for()
    assert page.locator("[data-id=asio-mic]").is_disabled()
    shot("asio-room")

    # Recordings.
    start("takes", record="mine", quiet=True)
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("Finish the recording you started and review?").wait_for()
    shot("review-mine")
    assert listed() == ["review.keep", "host.review.go"]
    page.locator("[data-id=review-confirm]").click()
    page.wait_for_function("opened.length===1")
    start("takes", record="auto")
    page.locator("[data-id=takes-folder]").wait_for()
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("Stop the decks and review?").wait_for()
    shot("review-playing")
    assert listed("play") == ["review.keep", "review.go"]

    # Rooms.
    start("takes", room=True, record="auto", quiet=True)
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("Leave the room and review?").wait_for()
    assert listed()[1] == "host.review.go"
    start("room", room=True, record="auto", quiet=True)
    page.locator("[data-id=leave-room]").click()
    page.wait_for_function("calls.some(c=>c.cmd==='offline')")
    assert not calls("stop"), "the desk saves it"
    start("room", room=True, record="mine", quiet=True)
    page.locator("[data-id=leave-room]").click()
    page.get_by_text("Save and leave?").wait_for()
    shot("leave-mine")
    assert not calls("offline")
    start("room", record="mine")
    page.locator("form.roomStart button[type=submit]").click()
    page.get_by_text("The recording you started will be finished").wait_for()
    shot("start-room")

    assert not errors, errors
    browser.close()
    print("Stop-first prompts passed by keyboard, mouse and agent")
