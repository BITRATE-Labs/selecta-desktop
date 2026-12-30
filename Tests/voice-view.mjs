// Voice chat in a mock room: a held Talk button, the deck keys, MIDI Learn's
// strip and the warnings. Its place in the title bar is in title-bar.mjs.
// Build first: npm run build.
// Run: node Tests/voice-view.mjs   Screenshots go to work/shots.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("voice", "work/shots", [
  "--mute-audio",
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
]);
const server = await suite.serve();
const edge = await suite.open();
try {
  const { call, evaluate, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source:
      mock +
      `
window.labInput=true;
const real=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>a?.req?.cmd==="sharing"&&a.req.action==="voice"
  ?{room:1,me:"dj-1",peers:["dj-2"],signals:[["dj-2",{kind:"hello",session:"a".repeat(32)}]]}
  :a?.req?.cmd==="binding"?{session:{target:"",source:"",ticket:1,listening:false},ports:[],bindings:{},factory:{},flx:[]}
  :a?.req?.cmd==="obs_control"&&a.req.action==="captures"?[]:real(cmd,a);
localStorage.setItem("selecta-voice",JSON.stringify({ready:true,mode:ask.get("mode")??"push",output:{id:"x",label:"x"}}));
if(!ask.has("solo"))joinRoom();
const some=snap.room.group?.people[1];
if(some)for(let i=3;i<=+(ask.get("djs")??2);i++)snap.room.group.people.push({...some,role:"dj-"+i,name:"DJ "+i});
`,
  });
  // A dialog that closes under a held Talk button lets go of it.
  const go = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?flx${query}`,
    });
    await until("no title bar", `!!document.querySelector('[data-id="room"]')`);
  };
  const click = (id) =>
    evaluate(`document.querySelector('[data-id="${id}"]').click()`);
  const until = async (what, expression, ms = 30000) => {
    for (const end = Date.now() + ms; !(await evaluate(expression));)
      if (Date.now() > end) throw Error(what);
      else await delay(50);
  };
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await go("&djs=2");
  await until("no call", `!!document.querySelector('[data-id="voice-join"]')`);
  const invite = `document.querySelector('[data-id="voice-invite"]')`;
  await until("no voice invitation", `!!${invite}`);
  const anchored = await evaluate(
    `(()=>{const hint=${invite}.getBoundingClientRect(),join=document.querySelector('header [data-id="voice-join"]').getBoundingClientRect();return hint.y>join.bottom&&hint.left>=0&&hint.right<=innerWidth&&Math.abs((hint.left+hint.right-join.left-join.right)/2)<2})()`,
  );
  assert.ok(anchored, "invitation isn't below its button");
  await shot("voice-invite");
  await evaluate(`${invite}.querySelector('[aria-label^="Dismiss"]').click()`);
  await delay(2220);
  assert.equal(
    await evaluate(`!!${invite}`),
    false,
    "hello repeated the invite",
  );
  await click("voice-join");
  const outputs = `[...document.querySelector('[data-id="voice-output"]')?.options??[]].filter(o=>o.value&&o.value!=="x")`;
  await until("no outputs", outputs + ".length>0");
  const label = await evaluate(`(()=>{const o=${outputs}.at(-1),s=o.parentNode;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,o.value);
    s.dispatchEvent(new Event("change",{bubbles:true}));return o.textContent})()`);
  await delay(200);
  const push = `document.querySelector('[data-id="voice-push"]')`;
  await until("no push switch", `${push}?.checked`);
  assert.equal(
    await evaluate(
      `document.querySelector('[data-id="voice-confirm"]').textContent`,
    ),
    "Join",
  );
  assert.doesNotMatch(
    await evaluate(`document.querySelector('.voiceSheet').textContent`),
    /on speakers|Uses push to talk|network address|desktop capture/,
  );
  await click("voice-push");
  await until(
    "voice activity still shows a shortcut",
    `!document.querySelector('[data-id="voice-key"]')`,
  );
  await click("voice-push");
  const keyButton = `document.querySelector('[data-id="voice-key"]')`;
  for (const [button, mask, text] of [
    ["middle", 4, "Middle mouse button"],
    ["back", 8, "Mouse button 4"],
    ["forward", 16, "Mouse button 5"],
  ]) {
    await click("voice-key");
    for (const [type, buttons] of [
      ["mousePressed", mask],
      ["mouseReleased", 0],
    ])
      await call("Input.dispatchMouseEvent", {
        type,
        button,
        buttons,
        x: 400,
        y: 300,
        clickCount: 1,
      });
    await until(
      "wrong " + button + " label",
      `${keyButton}?.textContent===${JSON.stringify(text)}`,
      2000,
    );
  }
  await click("voice-key");
  await evaluate(
    `document.querySelector('.mouseBindings [data-key="Mouse3"]').click()`,
  );
  await until(
    "no manual Mouse 4",
    `${keyButton}?.textContent==="Mouse button 4"`,
  );
  await evaluate(
    `${keyButton}.closest('.keyRow').querySelector('[aria-label^="Reset"]').click()`,
  );
  await until("missing F8", `${keyButton}?.textContent==="F8"`);
  await shot("voice-push");
  await click("voice-confirm");
  await until("not in voice", `!!document.querySelector(".voiceBar")`);
  await click("room");
  const talk = `document.querySelector('.voicePanel [data-id="voice-talk"]')`;
  await until("no Talk in the dialog", `!!${talk}`);
  const at =
    await evaluate(`(()=>{const b=${talk};b.scrollIntoView({block:"center"});
    const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const mouse = (type) =>
    call("Input.dispatchMouseEvent", {
      type,
      ...at,
      button: "left",
      clickCount: 1,
    });
  const live = `!!document.querySelector('.voiceBar [data-voice-self][data-speaking]')`;
  await mouse("mousePressed");
  await until("Talk did not open", live);
  // Your own picture lights too: a ring and a glow, and nothing moves.
  await until(
    "no light round your picture",
    `(()=>{const face=document.querySelector('.roomFaces [data-voice="dj-1"][data-speaking]');
      return !!face&&face.offsetWidth===24&&face.style.getPropertyValue("--loud")!==""&&
        +getComputedStyle(face,"::before").opacity>.4})()`,
  );
  // The bar of a muted DJ stays on the picture, off the name on a deck.
  assert.deepEqual(
    await evaluate(`[".roomFaces",".ownership"].map((place)=>{
      const el=document.querySelector(place+" [data-voice]");el.toggleAttribute("data-muted",true);
      const bar=getComputedStyle(el,"::after").content;el.removeAttribute("data-muted");return bar==="none"})`),
    [false, true],
  );
  await shot("voice-ring-1440");
  // Hold the same button through the audience switch. The room has
  // confirmed the move before the local speakers reach it.
  await evaluate(
    `snap.plan={...snap.view.board,mic:{who:"dj-1",mode:2}};snap.token++`,
  );
  await until(
    "chat kept sending on air",
    `${talk}?.getAttribute("aria-disabled")==="true" && !(${live})`,
  );
  await evaluate(
    `snap.view.board.mic=snap.plan.mic;snap.plan.mic=null;snap.token++`,
  );
  await delay(350);
  assert.equal(
    await evaluate(live),
    false,
    "chat resumed before going off air",
  );
  await evaluate("snap.view.board.mic=null;snap.token++");
  await until("the held Talk button did not come back", live);
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  await until("the dialog stayed", `!${talk}`);
  await delay(900);
  assert.equal(await evaluate(live), false, "Talk stayed open without a hand");
  await mouse("mouseReleased");

  // The deck keys still play while the Talk key is down.
  const press = (type, code, key = code) =>
    call("Input.dispatchKeyEvent", {
      type,
      code,
      key,
      windowsVirtualKeyCode:
        code === "F8" ? 119 : key.toUpperCase().charCodeAt(),
    });
  await evaluate("void (sent.length=0)");
  await press("keyDown", "F8");
  await press("keyDown", "KeyA", "a");
  await until(
    "Talk stopped the deck keys",
    `sent.some(r=>r.change.op==="play")`,
  );
  await press("keyUp", "KeyA", "a");
  await press("keyUp", "F8");

  // MIDI Learn covers the title bar and the footer. The strip takes over.
  await evaluate(`Object.assign(snap,{controller_aside:true,health:[{kind:"sound-drop",serious:true,
    text:"Sound may be cutting out",do:"Close other programs",since:Date.now(),reading:["Load","120%"]}]});snap.token++`);
  await click("map-decks");
  const strip = (id) =>
    `document.querySelector('.liveStrip [data-id="${id}"]')`;
  await until("no mute while mapping", `!!${strip("live-mute-voice")}`);
  assert.equal(
    await evaluate(`${strip("live-trouble")}.innerText.trim()`),
    "Sound may be cutting out. Close other programs.",
  );
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
  ]) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(300);
    for (const id of ["live-mute-voice", "live-trouble"])
      assert.ok(
        await evaluate(`(()=>{const r=${strip(id)}.getBoundingClientRect(),
          x=r.left+20,y=r.top+r.height/2;return r.bottom<=innerHeight&&r.right<=innerWidth&&
          !!document.elementFromPoint(x,y)?.closest('[data-id="${id}"]')})()`),
        `${id} is covered at ${width}`,
      );
    await shot("voice-mapping-" + width);
  }
  await click("live-mute-voice");
  await until("not muted", `!${strip("live-mute-voice")}`);
  await click("learn-done");
  await evaluate(
    "Object.assign(snap,{controller_aside:false,health:[]});snap.token++",
  );
  await until("mapping stayed open", `!document.querySelector(".mapDesk")`);

  // The main mix moves to the headphones friends are heard on.
  await evaluate(
    `snap.audio.choice.main=${JSON.stringify(label)};snap.token++`,
  );
  await until(
    "no crowd warning",
    `document.querySelector(".voiceMenu").textContent.includes("The crowd would hear")`,
  );
  await click("voice-settings");
  await until(
    "no way on",
    `!!document.querySelector('[data-id="voice-crowd"]')`,
  );
  await shot("voice-8-crowd-1440");
  await click("voice-crowd");
  await until(
    "still silent",
    `!document.querySelector('[data-id="voice-crowd"]')`,
  );

  // The audience mic's meter moves though the desk is not drawn again.
  await go("&solo");
  await evaluate(`Object.assign(snap.audio,{mic_open:true,mic_peak:.01,microphones:["Studio mic"]});
    snap.audio.choice.microphone="Studio mic";snap.token++`);
  await until("no mic", `!!document.querySelector('[data-id="mic-options"]')`);
  await click("mic-options");
  const meter = (n) =>
    `document.querySelector(".micMeter")?.getAttribute("aria-valuenow")==="${n}"`;
  await until("no meter", meter(33));
  await evaluate("snap.audio.mic_peak=.1");
  await until("the meter stands still", meter(67));
  await shot("mic-meter-1440");
  console.log(
    "held Talk, deck keys, mapping strip, crowd warning and mic meter passed",
  );
} finally {
  edge.close();
  server.close();
}
process.exit(0);
