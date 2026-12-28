"""Use the controller screens over live music, and answer the real stop-first prompts by
keyboard, mouse and agent, against a small fake desk.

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
import {AudienceMic} from "./src/audience-mic";
import {appAction} from "./src/agent-app";
import {loadFeatures} from "./src/flags";
import {setSetting} from "./src/settings-store";
window.setSetting=setSetting;
window.act=appAction;
const deck=(playing,owner)=>({id:"a".repeat(64),rev:1,starts:1,fader:.8,length:4800000,pos:9,playing,owner,marks:{bpm:120,grid:0,cue:0,drop:0}});
const root=createRoot(document.getElementById("app"));
let s,scene,map;
const midi=()=>({pinned:false,check:s.check??null,settings:{automatic:true,feedback:true,ticks:3600,invert:[]},profile:{model:"FLX4",turn:s.turn??null,device:"DDJ-FLX4",lights:true,stopped:false,notice:"",last:""},ports:[{id:"p",label:"DDJ-FLX4"}],mapping:{controls:{}}});
const mapped={session:{ticket:1,target:"",source:"",listening:false},ports:[{id:"p",label:"DDJ-FLX4"}],bindings:{},factory:{},flx:["p"]};
const report=()=>({build:{app:"0.7.12",network:{major:2,minor:7}},audio:{driver:"WASAPI",running:true,output_hz:48000,last_block_frames:480,cue_isolated:true},midi:{inputs:1,learned:0,model:"FLX4",listening:!!s.listening,messages:0,delayed_resets:0,events:[]},session:{kind:s.review?"review":"solo",playing:0},usage_enabled:false,health:{items:[],numbers:{sound_load:12,sound_worst:31},earlier:[]}});
window.__TAURI_INTERNALS__={invoke:async(command,{req}={})=>{
 if(command!=="request")throw command;
 const {cmd,action}=req;
 if(cmd==="features")return {kind:"release",on:{flx:true,asio:true},list:[]};
 if(!["log","midi","takes","audio_devices","asio_drivers","agent"].includes(cmd)&&action!=="status")window.calls.push(req);
 if(cmd==="binding"){if(action==="open")map=structuredClone(mapped);if(action==="close")map.session=null;return structuredClone(map);}
 if(cmd==="midi")return midi();
 if(cmd==="midi_check"&&action==="start"){window.checked=true;s.check={model:"FLX4",count:0,actions:0,unique:0,jump:null,dropped:0,last:null,tail:[],lamp:null,key_step:0,meters:{state:"idle",samples:0}};return;}
 if(cmd==="calibrate"&&action==="start"){window.turned=true;s.turn={side:null,ticks:0};return;}
 if(cmd==="diagnostics"){if(action==="listen"){s={...s,listening:true};}return report();}
 if(cmd==="control"){
  // The room agrees a moment later.
  setTimeout(()=>{
   const b=s.view.board,{op,side}=req.change;
   s={...s,view:{...s.view,board:{...b,decks:b.decks.map((d,i)=>i!==side?d:op==="fader"?{...d,fader:req.change.value}:{...d,playing:op==="play"})}}};
   draw();
  },150);
  return;
 }
 if(cmd==="local_audio"){
  const {name,value}=req;
  if(value&&s.record&&!s.recordings.automatic)throw "Finish your recording first. It will be saved in Recordings";
  s={...s,audio:{...s.audio,mic_open:true,local:{...s.audio.local,...(name==="mic"?{mic:value}:name==="miccue"?{mic_cue:!!value}:{})}}};draw();return;
 }
 if(["room","join"].includes(cmd)&&s.audio.local.mic)throw "Turn off your microphone and line inputs first";
 if(cmd==="stop"){const name=s.recordings.active;s={...s,record:undefined,recordings:{...s.recordings,active:null}};draw();return name;}
 if(cmd==="audio"){
  const {microphone,asio:a}=req.choice;
  if(a?.mic!=null&&s.record&&!s.recordings.automatic)throw "Finish your recording first. It will be saved in Recordings";
  if(a||microphone!==s.audio.choice.microphone){s={...s,audio:{...s.audio,choice:req.choice}};draw();}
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
 window.calls=[];window.closes=0;window.opened=[];window.checked=window.turned=false;
 scene=name;
 const role=x.room?"dj-1":"solo";
 const person=(role,name)=>({role,name,access:role==="dj-1"?(x.listener?"listener":"owner"):"member",live:true,connected:true,build:{app:"0.7.12",network:{major:2,minor:7}},rtt_ms:20});
 s={token:1,view:{board:{decks:x.decks??[deck(true,role),deck(true,x.room?"dj-2":role),deck(false,null),deck(false,null)],sampler:{mask:x.pads?1:0}},phones:{cue:[]},levels:{}},
  room:{role,online:true,invite:"",group:x.room?{ended:null,network:{major:2,minor:7},ballot:null,people:[person("dj-1","You"),person("dj-2","Ana")],timing:{leader:"dj-2",generation:1,proposal:null},settings:{open_control:!x.owned,listing:null,listed:""},decks:[],samples:[],transfers:[],phase:""}:null},
  record:x.record?[48000*754,true,true,false,0]:undefined,
  recordings:{automatic:x.record==="auto",active:x.record?"take-1766700000000-bbbb":null,folder:"D:/Sets",custom:false,free:2**38,active_free:2**38,stopped:null},
  audio:{running:true,separate:true,devices:[{name:"Speakers",channels:2}],microphones:["Studio mic"],choice:{main:"",phones:"",pair:0,microphone:x.mic||x.chosen?"Studio mic":""},mic_peak:x.peak??0,mic_error:x.unplugged?"Microphone unplugged":"",local:{mic:x.mic?1:0,mic_level:.6,mic_low:1,mic_high:1,input:[0,0,0,0],line:[]},error:""},
  review:x.review?{cursor:0}:undefined,controller:name==="popup"?"FLX4":null,midi:{},learning:null,importing:{}};
 if(x.quiet)s.view.board.decks=s.view.board.decks.map(d=>({...d,playing:false}));
 if(x.line){s.audio.choice.asio={channels:[0]};s.audio.local.input[0]=1;}
 if(x.obs)s.obs={};
 if(x.empty)s.view.board.decks=s.view.board.decks.map(()=>({...deck(false,null),length:0}));
 n++;draw();
};
window.features=loadFeatures;
window.lose=()=>{map.session=null};
const asio={driver:"Virtual ASIO",version:1,rate:48000,preferred:256,min:256,max:256,step:0,inputs:["In 1","In 2","In 3"],outputs:["Out 1","Out 2"]};
let n=0;
function draw(){
 const p={key:n,s,title:()=>"Orchard Wire",close:()=>{window.closes++;root.render(null);}};
 const {key,...rest}=p;
 root.render(scene==="map"?<LearnDecks key={key} {...rest} settings={()=>{}}/>
  :scene==="controllers"?<Learn key={key} {...rest} choose={()=>{}}/>
  :scene==="diagnostics"?<Diagnostics key={key} {...rest}/>
  :scene==="audio"?<AudioSetup key={key} {...rest} initial="devices"/>
  :scene==="mic"?<footer style={{position:"fixed",bottom:0,left:0,right:0}}><AudienceMic key={key} s={s} setup={()=>window.opened.push("audio")}/></footer>
  :scene==="popup"?<ControllerAudio key={key} s={s} ready blocked={false} settle={()=>{}}/>
  :scene==="takes"?<Takes key={key} {...rest} performance={false} setPerformance={()=>{}} open={async k=>{window.opened.push(k)}}/>
  :<RoomSetup key={key} {...rest} lib={{songs:[],qa:"room-one"}}/>);
}
"""
with TemporaryDirectory() as tmp, sync_playwright() as driver:
    path = Path(tmp)
    subprocess.run(["node", "-e", """
require("esbuild").build({stdin:{contents:require("node:fs").readFileSync(0,"utf8"),
resolveDir:process.cwd(),loader:"tsx"},jsx:"automatic",define:{"import.meta.url":"location.href","import.meta.env":"{}","import.meta.glob":"sceneFiles"},
banner:{js:"window.sceneFiles=()=>({});"},
loader:{".png":"dataurl",".svg":"dataurl",".vert":"text",".frag":"text",".woff2":"dataurl"},bundle:true,outfile:process.argv[1],
plugins:[{name:"worker",setup(b){b.onLoad({filter:/voice-gate-worklet/},()=>({contents:'export default ""'}))}}]}).catch(()=>process.exit(1));
""", str(path / "test.js")], cwd=root, input=fixture, text=True, check=True, encoding="utf8")
    html = path / "index.html"
    html.write_text('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="test.css"><div id="app"></div><script src="test.js"></script>')
    browser = driver.chromium.launch(args=["--disable-gpu", "--mute-audio", "--disable-features=msWindowTabManagerPublic", "--edge-skip-compat-layer-relaunch"])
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

    def strip(where, picture=None):
        """The music in reach on a controller screen, by keyboard and mouse."""
        assert not page.locator("[data-id=stop-first]").count()
        text = page.locator(f"{where} [data-id=live-strip]").inner_text()
        assert "Your controller can’t move the mix" in text
        assert "Orchard Wire" in text and "−01:39" in text, text
        assert not paused() and not calls("local_audio", "stop", "offline")
        shot(picture)
        page.locator("[data-id=live-fader-0]").focus()
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("ArrowLeft")
        page.wait_for_function("calls.filter(c=>c.change?.op==='fader').at(-1)?.change.value===0.76")
        page.locator("[data-id=live-play-0]").focus()
        page.keyboard.press("Enter")
        page.locator('[data-id=live-play-0][aria-label="Play deck 1"]').click()
        page.locator('[data-id=live-play-0][aria-label="Pause deck 1"]').wait_for()
        assert paused() == [0]

    # The controller screens open over music, a live mic, a recording and a review.
    mapped = 'dialog.mapDesk[open]'
    start("map", record="mine", mic=True, pads=True)
    page.wait_for_selector(mapped + ' [data-id="learn-source"]')
    strip(mapped, "map-playing")
    page.locator("[data-id=live-mute-mic]").focus()
    page.keyboard.press("Enter")
    page.wait_for_selector("[data-id=live-mute-mic]", state="detached")
    assert calls("local_audio")[-1]["name"] == "mic" and calls("local_audio")[-1]["value"] == 0
    page.locator("[data-id=live-stop-pads]").click()
    assert calls("control")[-1]["change"]["op"] == "sample"
    page.locator("[data-id=learn-done]").click()
    page.wait_for_function("closes===1")
    start("map", review=True)
    page.wait_for_selector(mapped + ' [data-id="learn-source"]')
    assert not calls("offline") and not page.locator("[data-id=live-play-0]").count()
    # In a room without open control only this DJ's decks can be moved.
    for owned in (True, False):
        start("map", room=True, owned=owned)
        page.wait_for_selector(mapped + ' [data-id="live-play-1"]')
        assert page.locator("[data-id=live-play-0]").is_enabled()
        assert page.locator("[data-id=live-play-1]").is_disabled() == owned
    # Nothing playing: the sentence, and no decks.
    start("map", quiet=True)
    page.wait_for_selector(mapped + " [data-id=live-strip]")
    assert not page.locator("[data-id=live-play-0]").count()
    # The desk took the controller back.
    page.evaluate("lose()")
    page.wait_for_function("closes===1")

    start("controllers", record="auto")
    page.locator("[data-id=check-start]").click()
    page.wait_for_selector('dialog[aria-label="Check controls"] [data-id=live-play-0]')
    strip('dialog[aria-label="Check controls"]', "check-playing")
    start("controllers")
    page.locator("summary", has_text="jog").first.click()
    page.locator("[data-id=flx-measure]").click()
    page.wait_for_selector("[data-id=live-play-0]")
    strip("dialog", "turn-playing")
    start("diagnostics", record="auto")
    assert not page.locator("[data-id=live-strip]").count()
    page.locator("[data-id=diagnostic-listen]").click()
    page.wait_for_selector("[data-id=diagnostic-stop]")
    strip("dialog", "diagnostics-playing")

    # Picking a microphone mid-set asks nothing. Going on air may.
    mic = page.locator("[data-id=wasapi-mic]")
    start("audio", record="mine")
    mic.select_option("Studio mic")
    page.wait_for_selector(".micCard [data-id=mic-2]")
    assert calls("audio")[0]["choice"]["microphone"] == "Studio mic"
    assert not page.locator("[data-id=stop-first]").count() and not paused()
    page.locator("[data-id=mic-cue]").click()
    prompt("Finish the recording you started?", "microphone")
    page.locator("[data-id=stop-keep]").click()
    page.wait_for_selector("[data-id=stop-first]", state="detached")
    assert not calls("stop")
    page.locator("[data-id=mic-cue]").click()
    prompt("Finish the recording you started?")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector("[data-id=mic-cue][aria-pressed=true]")
    assert len(calls("stop")) == 1 and not paused()
    start("audio", record="auto", chosen=True, peak=.3)
    page.locator("[data-id=mic-2]").click()
    page.wait_for_selector("[data-id=mic-2][aria-pressed=true]")
    assert not page.locator("[data-id=stop-first]").count()
    shot("microphone-automatic")

    # The footer: one click on air in the last mode, one click off.
    def seen(name):
        return name in [c["selector"] for c in agent("ui", level="full")["controls"]]

    start("mic")
    assert not page.locator("footer button").count(), "no mic is chosen"
    start("mic", chosen=True)
    footer = page.locator("footer")
    assert "Audience mic" in footer.inner_text() and not seen("enable-mic")
    page.locator("[data-id=enable-mic]").click()
    page.locator("[data-id=mute-mic]", has_text="On air").wait_for()
    assert [(c["name"], c["value"]) for c in calls("local_audio")] == [("mic", 2)]
    assert not calls("audio") and not paused() and seen("mute-mic")
    shot("mic-on-air")
    agent("click", selector="mute-mic", level="full")
    page.wait_for_selector("[data-id=enable-mic]")
    # A script's click never opens it.
    page.evaluate("document.querySelector('[data-id=enable-mic]').click()")
    assert [c["value"] for c in calls("local_audio")] == [2, 0]
    page.locator("[data-id=mic-options]").click()
    page.locator("#audience-mic [data-id=mic-1]").wait_for()
    assert not any(seen(n) for n in ("mic-1", "mic-2", "mic-cue", "wasapi-mic"))
    page.locator("#audience-mic [data-id=mic-1]").click()
    page.wait_for_selector("#audience-mic [data-id=mic-1][aria-pressed=true]")
    box = page.locator("#audience-mic").bounding_box()
    assert box["x"] >= 0 and box["y"] >= 0 and box["x"] + box["width"] <= 1100
    shot("mic-options")
    # The question outlives the panel it was asked from.
    start("mic", chosen=True, record="mine")
    page.locator("[data-id=mic-options]").click()
    page.locator("#audience-mic [data-id=mic-2]").click()
    prompt("Finish the recording you started?")
    page.locator("[data-id=stop-go]").click()
    page.locator("[data-id=mute-mic]").wait_for()
    start("mic", chosen=True, room=True)
    # A room DJ can open the mic. A script and a listener cannot.
    page.evaluate("document.querySelector('[data-id=enable-mic]').click()")
    assert not calls("local_audio")
    page.locator("[data-id=enable-mic]").click()
    page.locator("[data-id=mute-mic]").wait_for()
    assert [(c["name"], c["value"]) for c in calls("local_audio")] == [("mic", 2)]
    start("mic", chosen=True, room=True, listener=True)
    page.locator("[data-id=mute-mic]").wait_for(state="detached")
    assert not page.locator("[data-id=enable-mic]").count()
    assert not calls("local_audio")
    start("mic", chosen=True, unplugged=True)
    page.locator("[data-id=enable-mic]", has_text="Microphone unplugged").wait_for()

    # A live microphone and a new room: one question, then the room.
    start("room", mic=True, quiet=True, empty=True)
    page.locator("form.roomStart button[type=submit]").click()
    prompt("Turn off your live inputs to start a room?", "room-mic")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_function("calls.filter(c=>c.cmd==='room').length===2")
    assert [(c["name"], c["value"]) for c in calls("local_audio")] == [("mic", 0), ("miccue", 0)]

    # The ASIO tab does the same, and says why when it can't.
    def asio(**x):
        start("audio", **x)
        page.locator("[data-id=audio-driver]").select_option("Virtual ASIO")
        page.locator("[data-id=asio-inputs] summary").click()

    start("audio")
    page.locator("[data-id=audio-driver]").select_option("Virtual ASIO")
    assert "This will briefly interrupt audio." in prompt("Switch audio now?", "asio-playing")
    assert listed("play") == ["stop-decks.keep", "stop-decks.go"]
    page.keyboard.press("Enter")
    page.wait_for_selector("[data-id=stop-first]", state="detached")
    assert not paused() and not calls("audio")
    page.locator("[data-id=audio-driver]").select_option("Virtual ASIO")
    page.locator("[data-id=stop-go]").click()
    page.wait_for_selector("[data-id=asio-apply]")
    page.get_by_text("Opening ASIO will briefly interrupt audio.").wait_for()
    assert not paused()
    # The popup when a controller connects asks the same way.
    page.evaluate("setSetting('asio.connect','always','FLX4')")
    for x, answers in [({"mic": True}, ["stop-decks.keep"]),
                       ({"record": "mine"}, ["stop-decks.keep", "host.stop-decks.go"]),
                       ({"record": "auto"}, ["stop-decks.keep", "stop-decks.go"])]:
        start("popup", **x)
        page.locator('.audioNotice[aria-label="Switch audio now?"]').wait_for()
        text = page.locator("[data-id=stop-first]").inner_text()
        assert ("turn off your microphone" in text) == bool(x.get("mic")), text
        assert listed() == answers, x
    shot("popup-playing")
    agent("click", selector="stop-decks.go", level="play")
    page.wait_for_function("calls.some(c=>c.cmd==='audio')")
    assert not paused() and calls("audio")[0]["choice"]["asio"]["device"]["driver"] == "DDJ-FLX4 ASIO"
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
    page.get_by_text("Line inputs can’t be used in a room.").wait_for()
    assert page.locator("[data-id=asio-line-0]").is_disabled()
    assert page.locator("[data-id=asio-mic]").is_enabled()
    shot("asio-room")

    # Recordings.
    start("takes", record="mine", quiet=True)
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("Finish your recording to start the review?").wait_for()
    page.get_by_text("Selecta will finish and save your current recording.").wait_for()
    shot("review-mine")
    assert listed() == ["review.keep", "host.review.go"]
    page.locator("[data-id=review-confirm]").click()
    page.wait_for_function("opened.length===1")
    start("takes", record="auto")
    page.locator("[data-id=takes-folder]").wait_for()
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("Stop playback to review this recording?").wait_for()
    shot("review-playing")
    assert listed("play") == ["review.keep", "review.go"]

    # A microphone goes silent in a review, so say so.
    start("takes", mic=True, quiet=True)
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("This will clear the decks and mute your microphone.").wait_for()
    start("takes", line=True, obs=True, quiet=True)
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("This will clear the decks, stop output to OBS, and mute your line inputs.").wait_for()
    page.locator("[data-id=review-cancel]").click()
    assert not page.evaluate("opened.length")

    # Rooms.
    start("takes", room=True, record="auto", quiet=True)
    page.locator("[data-id=open-take-1766600000000-aaaa]").click()
    page.get_by_text("Leave the room to review this recording?").wait_for()
    assert listed()[1] == "host.review.go"
    start("room", room=True, record="auto", quiet=True)
    page.locator("[data-id=leave-room]").click()
    page.wait_for_function("calls.some(c=>c.cmd==='offline')")
    assert not calls("stop"), "the desk saves it"
    start("room", room=True, record="mine", quiet=True)
    page.locator("[data-id=leave-room]").click()
    page.get_by_text("Save your recording and leave the room?").wait_for()
    shot("leave-mine")
    assert not calls("offline")
    start("room", record="mine")
    page.locator("form.roomStart button[type=submit]").click()
    page.get_by_text("Selecta will finish and save your recording.").wait_for()
    page.get_by_text("This will stop playback and clear the decks.").wait_for()
    page.locator("[data-id=bring-tracks]").check()
    page.get_by_text("This will stop playback and load your tracks into the room, where everyone can hear them.").wait_for()
    assert not calls("room")
    shot("start-room")
    start("room", room=True, record="mine")
    page.locator("[data-id=close-room]").click()
    page.get_by_text("This will stop playback for everyone. The room’s codes and invite links will no longer work.").wait_for()
    page.get_by_text("Your current recording will also end.").wait_for()
    assert not calls("manage")

    assert not errors, errors
    browser.close()
    print("Stop-first prompts passed by keyboard, mouse and agent")
