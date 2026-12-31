// Exercise the real mode controls and dialog against an in-memory sender.
// No credentials, hardware or outside destination are involved.
import assert from "node:assert/strict";
import console from "node:console";
import { controls } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
import { fakeBroadcast } from "./streaming-ui.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, key, e, edge, shot, size, until, dispose } =
  await openDesk("performance");
const { click } = controls(edge.page);
const fixture =
  mock +
  "\n(" +
  fakeBroadcast.toString() +
  ")(window);" +
  `
  window.select=(id)=>document.querySelector('[data-id="'+id+'"]');
  window.choice=(id,val)=>{
    const i=select(id);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(i,val);
    i.dispatchEvent(new Event("change",{bubbles:true}));
  };
  const saved = (name) => window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"broadcast",action:"save",profile:{outputs:[{service:"vrcdn",key:"example-input"}],venue:"orbit",name,kbps:3000}}});
  if(!ask.has("empty")) {
    saved("Opening");saved("Second stage");
    if(ask.has("auto")||ask.has("autoagain")) streamPolicy.mode="always";
  }
  window.starts = () => streamCalls.filter(a=>a==="start").length;
  window.button = (text) => Array.from(document.querySelectorAll("button")).find(b=>b.innerText.includes(text));
  window.fixtureId = ask.get("case");
`;
const press = async (id) => {
  await until('!!select("' + id + '") && !select("' + id + '").disabled');
  await click('[data-id="' + id + '"]');
};
const perf = "toolbar-performance",
  practice = "toolbar-practice";
const armed = 'select("cast-live")?.dataset.state==="armed"';
const pressed = (id) =>
  'select("' + id + '")?.getAttribute("aria-pressed")==="true"';
const dialog = '!!document.querySelector(".performancePrompt")';
const noStart = async () => {
  assert.equal(await e("starts()"), 0);
  assert.equal(await e("!!window.direct"), false);
};
const noStream = async (n) => {
  assert.equal(await e(dialog), false);
  assert.equal(await e("starts()"), n);
  assert.equal(await e("!!window.direct"), false);
};
const boot = async (tag, mode) => {
  await navigate("visuals&library=80&case=" + tag + "&" + tag);
  await until(
    'window.fixtureId==="' +
      tag +
      '" && ' +
      pressed(mode) +
      ' && streamCalls.includes("performance")',
  );
  await noStream(0);
};
async function stop() {
  await until('select("cast-live")?.dataset.state==="live"');
  await press("cast-live");
  await press("cast-stop");
  await press("end-confirm");
  await until('!window.direct && !!select("cast-review")');
}
const notice = 'select("stream-notice")';
async function trouble() {
  const set = (values) =>
    e("Object.assign(window.direct.transport," + JSON.stringify(values) + ")");
  const shows = (state) => until(notice + '?.dataset.state==="' + state + '"');
  assert.equal(await e("!!" + notice), false);
  await set({ state: "reconnecting" });
  await shows("reconnecting");
  assert.equal(await e('!!select("stream-again")'), false);
  await shot("notice-reconnecting");
  await press("stream-notice-close");
  await until("!" + notice);
  await set({ state: "live" });
  await until('select("cast-live").dataset.state==="live"');
  await e("window.direct.age=6000");
  await shows("picture stopped");
  await shot("notice-picture");
  await e("window.direct.age=10");
  await until("!" + notice);
  // Closing one notice does not hide the next one.
  await set({
    state: "failed",
    error: "VRCDN refused the stream. Check the stream key.",
  });
  await e("window.direct.outputs=[window.direct.transport]");
  await shows("stopped");
  for (const [w, h] of [
    [900, 640],
    [1920, 1080],
    [1366, 768],
  ]) {
    await size(w, h);
    const box = await e(
      `(()=>{const {left,right,top,bottom}=${notice}.getBoundingClientRect();return {left,right,top,bottom}})()`,
    );
    assert.ok(box.left >= 0 && box.right <= w && box.bottom - box.top < 120);
    await shot("notice-stopped-" + w);
  }
  const before = await e("starts()");
  await press("stream-again");
  await until("starts()===" + (before + 1) + "&& !" + notice);
  await until('select("cast-live").dataset.state==="live"');
}
async function prompt() {
  await press(practice);
  await press(perf);
  await until(dialog);
  assert.equal(await e('select("cast-always").checked'), false);
  assert.equal(
    await e(
      'select("cast-perform").closest(".castPanel").querySelector("h3").textContent',
    ),
    "VRCDN · Second stage",
  );
}
async function startup(mode) {
  await e('button("File").click()');
  await until('!!button("Settings…")');
  await e('button("Settings…").click()');
  await press("settings-general");
  await until('!!select("startup-mode")');
  await e('choice("startup-mode","' + mode + '")');
  await until(
    'JSON.parse(localStorage["test.settings"]).values["record.startMode"]==="' +
      mode +
      '"',
  );
}
try {
  await install(fixture);
  await boot("empty", practice);
  await press(perf);
  await noStream(0);
  // Red while the set is captured or waits for music, and only then.
  for (const [state, desk] of [
    ["armed", "snap.record=null;snap.recordings.armed=[true,true]"],
    ["on", "snap.record=[48000,true,true,false,0]"],
    ["", "snap.record=[48000,true,true,true,0]"],
    ["", "snap.record=null;snap.recordings.armed=null"],
  ]) {
    await e(desk);
    await until(`(select("set-take").dataset.state??"")==="${state}"`);
  }
  assert.equal(await e('select("set-take").textContent'), "00:00");
  await boot("last", perf);
  await press(practice);
  await e('select("toolbar-performance").click()');
  await until(pressed(perf));
  await noStream(0);
  await prompt();
  const ready = 'select("cast-preview")?.dataset.state==="ready"';
  await until(ready);
  assert.equal(await e('select("cast-preview").dataset.venue'), "orbit");
  const pixel = 'select("cast-preview").querySelector("canvas").toDataURL()';
  const first = await e(pixel);
  await until(pixel + "!==" + JSON.stringify(first));
  await noStart();
  for (const [w, h] of [
    [1024, 600],
    [1366, 768],
    [1920, 1080],
    [3840, 2160],
  ]) {
    await size(w, h);
    await until(`window.innerWidth===${w} && window.innerHeight===${h}`);
    const fit = await e(`(()=>{
      const b=select('cast-preview').getBoundingClientRect();
      const action=select('cast-perform').getBoundingClientRect();
      return {width:b.width,height:b.height,top:b.y,bottom:action.bottom,visible:action.bottom<=innerHeight&&b.top>0&&b.bottom<action.top};
    })()`);
    assert.ok(
      fit.visible && Math.abs(fit.width / fit.height - 16 / 9) < 0.01,
      JSON.stringify([w, fit]),
    );
    if (w === 1366) await shot("ask");
  }
  await size(1366, 768);
  await e('select("cast-perform").click()');
  assert.equal(await e("starts()"), 0);
  await press("cast-always");
  await press("cast-decline");
  assert.ok(await e(pressed(perf)));
  await noStream(0);
  await until("window.preview===0");
  await e("window.delayPreview=true");
  await prompt();
  await until("!!window.finishPreview");
  await key("Escape");
  await until("!" + dialog);
  await e("window.delayPreview=false;window.finishPreview()");
  await until("window.preview===0");
  await e("window.previewFailed=true");
  await prompt();
  await until('select("cast-preview")?.dataset.state==="error"');
  await e(
    "window.previewFailed=false;select('cast-preview').querySelector('button').click()",
  );
  await until(ready);
  await key("Escape");
  await until("!" + dialog);
  await noStream(0);
  await prompt();
  await press("cast-perform");
  await until("window.direct?.profile.id===2");
  assert.ok(await e("window.previewAtStart"));
  await until("window.preview===0");
  assert.equal(await e("streamPolicy.mode"), "ask");
  await stop();
  await key("Escape");
  await prompt();
  await press("cast-always");
  await press("cast-perform");
  await until("window.lastStart?.automatic===true && starts()===2");
  await press(practice);
  await press(perf);
  assert.equal(await e("starts()"), 2);
  await press("end-stream");
  await until('!!select("end-confirm")');
  await shot("stop-stream");
  await key("Escape");
  await until('!select("end-confirm")');
  assert.equal(await e("window.direct?.profile.id"), 2);
  await press("end-stream");
  await press("end-confirm");
  await until("!window.direct");
  assert.ok(await e(pressed(practice)));
  await until(armed);
  await press(practice);
  await shot("auto");
  await press(perf);
  await until("window.direct?.profile.id===2 && starts()===3");
  assert.equal(await e(dialog), false);
  await trouble();
  await stop();
  await e('choice("cast-policy","off")');
  await until('streamPolicy.mode==="off"');
  await key("Escape");
  await press(practice);
  await press(perf);
  await noStream(4);
  await startup("practice");
  await boot("auto", practice);
  await until(armed);
  await startup("performance");
  await boot("autoagain", perf);
  await press(perf);
  await noStream(0);
  assert.deepEqual(edge.logs, []);
  console.log(
    "Practice, Performance, Last, trusted transitions, Escape, Stay offline, Always, Stop, existing sender, Off and no launch broadcast passed",
  );
} finally {
  await dispose();
}
