// The first switch to Performance, for a DJ with nothing set up, one with
// only OBS, one with a saved stream key and one who just wants to play.
// Build first. Run: node Tests/performance-setup-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { readFileSync } from "node:fs";
import { controls } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
import { fakeBroadcast } from "./streaming-ui.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, key, e, edge, shot, size, until, dispose } =
  await openDesk("performance-setup");
const { click } = controls(edge.page);
const scene = JSON.parse(readFileSync("src/stage-simple.json", "utf8"));
const fixture =
  mock +
  "\n(" +
  fakeBroadcast.toString() +
  ")(window);" +
  `
  window.select=(id)=>document.querySelector('[data-id="'+id+'"]');
  window.type=(id,value)=>{
    const i=select(id);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,value);
    i.dispatchEvent(new Event("input",{bubbles:true}));
  };
  window.starts=()=>streamCalls.filter((a)=>a==="start").length;
  window.cards=()=>[...document.querySelectorAll(".performCard")].map((c)=>
    (c.dataset.done==="true"?"+":c.dataset.next==="true"?">":"-")+c.querySelector(".performState").textContent);
  const invoke=window.__TAURI_INTERNALS__.invoke;
  window.scene=${JSON.stringify({ ...scene, name: "Night drive" })};
  window.shows={};
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>a?.req?.cmd==="visuals"&&a.req.action==="list"
    ?{media:[],layouts:{},shows:window.shows}:invoke(cmd,a);
  window.obs={state:ask.has("obs")?"connected":"missing",collection:null,port:4455,typed:false,trouble:null,added:[]};
  if(ask.has("key")){
    invoke("request",{req:{cmd:"broadcast",action:"save",profile:{outputs:[{service:"vrcdn",key:"example-input"}],venue:"simple",name:"Club night",kbps:3000}}});
    shows={simple:{revision:1,layout:scene}};
  }
  if(ask.has("always"))streamPolicy.mode="always";
  window.fixtureId=ask.get("case");
`;
const press = async (id) => {
  await until('!!select("' + id + '") && !select("' + id + '").disabled');
  await click('[data-id="' + id + '"]');
};
const perf = "toolbar-performance",
  practice = "toolbar-practice";
const setup = '!!document.querySelector(".performSetup[data-known=true]")';
const question = '!!document.querySelector(".performancePrompt")';
const performing = `select("${perf}").getAttribute("aria-pressed")==="true"`;
const boot = async (tag, query = "") => {
  await navigate("visuals&library=40&firstset&case=" + tag + query);
  await until(
    `window.fixtureId==="${tag}" && !!select("${practice}") && streamCalls.includes("performance")`,
  );
  await press(practice);
  assert.equal(await e(setup), false);
};
// The switch is over before the window is there, and the decks stay as they are.
const first = async () => {
  const sent = await e("sent.length");
  await press(perf);
  assert.ok(await e(performing));
  await until(setup);
  assert.equal(await e(question), false);
  assert.equal(await e("sent.length"), sent);
  assert.equal(await e("starts()"), 0);
};
const cards = async (...expected) =>
  until(
    `JSON.stringify(cards())===${JSON.stringify(JSON.stringify(expected))}`,
  );
const fits = `(()=>{
  const box=document.querySelector("dialog:modal").getBoundingClientRect();
  return box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight&&
    [...document.querySelectorAll(".performActions button,.performCard button,.performCard b")].every((b)=>{
      const r=b.getBoundingClientRect(),p=b.closest(".performCard,.performActions").getBoundingClientRect();
      return b.scrollWidth<=b.clientWidth+1&&r.left>=p.left-1&&r.right<=p.right+1})&&
    select("perform-close").getBoundingClientRect().bottom<=box.bottom;
})()`;
try {
  await install(fixture);

  // Nothing set up. Every card opens the panel that is already there.
  await boot("nothing");
  await shot("switch-practice");
  await first();
  await cards(">Not set up", "-Not set up", "-Not set up");
  assert.equal(await e("!!select('perform-go-live')"), false);
  for (const [w, h] of [
    [700, 600],
    [1024, 600],
    [1366, 768],
    [1920, 1080],
    [3840, 2160],
  ]) {
    await size(w, h);
    await until(`innerWidth===${w} && innerHeight===${h}`);
    assert.ok(await e(fits), "the setup fits " + w);
    await shot("1-nothing-" + w);
  }
  await size(1366, 768);
  await press("perform-visuals");
  await until('!!document.querySelector(".vjDesk:not(.vjHidden) .vjReturn")');
  assert.equal(await e(setup), false);
  await shot("2-visuals");
  await e("void(shows={simple:{revision:1,layout:scene}})");
  await click(".vjReturn");
  await until(setup);
  await cards("+Night drive", ">Not set up", "-Not set up");
  await shot("3-visuals-done");
  await press("perform-stream");
  await until('!!select("cast-name")');
  assert.equal(await e(setup), false);
  await e('type("cast-name","Club night")');
  await e('type("cast-key","example-input")');
  await shot("4-stream");
  await press("cast-save");
  await until('!!select("cast-review")');
  await key("Escape");
  await until(setup);
  await cards("+Night drive", "+VRCDN", ">Not set up");
  await shot("5-stream-done");
  // A choice for the next switch. It starts nothing now.
  await e('select("perform-live-always").click()');
  assert.equal(await e("streamPolicy.mode"), "ask");
  await press("perform-live-always");
  await until('streamPolicy.mode==="always"');
  await until(
    'select("perform-live-always").getAttribute("aria-pressed")==="true"',
  );
  await shot("6-automatic");
  await press("perform-outputs");
  await until('!!document.querySelector("dialog .obsConnect")');
  await shot("7-outputs");
  await e("void(output.always=['simple'])");
  await key("Escape");
  await until(setup);
  await cards("+Night drive", "+VRCDN", "+Spout on");
  assert.equal(await e("select('perform-close').textContent"), "Done");
  await shot("8-all-done");
  assert.equal(await e("starts()"), 0);
  await press("perform-go-live");
  await until(question);
  assert.equal(await e(setup), false);
  assert.equal(await e("starts()"), 0);
  await shot("9-go-live");
  await press("cast-perform");
  await until("starts()===1");
  assert.equal(await e("streamPolicy.mode"), "always");
  // The way back shows it as live.
  await press("performance-setup");
  await until(setup);
  await cards("+Night drive", "+VRCDN · Live", "+Spout on");
  assert.equal(await e("!!select('perform-go-live')"), false);
  await shot("10-live");
  // Trouble with the stream waits under the bar, clear of the switch.
  await e("void(direct.transport.state='reconnecting')");
  await until('!!select("stream-notice")');
  await shot("11-trouble");
  await press("perform-close");
  await until("!" + setup);
  assert.equal(await e("starts()"), 1);
  assert.ok(
    await e(
      `select("stream-notice").getBoundingClientRect().top>=select("${perf}").getBoundingClientRect().bottom`,
    ),
  );
  await shot("12-notice");

  // Only OBS.
  await boot("only-obs", "&obs");
  await first();
  await cards(">Not set up", "-Not set up", "-Connected");
  await shot("obs-only");
  await press("perform-close");

  // A saved key. The setup comes first, the question on the next switch.
  await boot("saved", "&key");
  await first();
  await cards("+Night drive", "+VRCDN", ">Not set up");
  await shot("key-saved");
  await press("perform-close");
  await until("!" + setup);
  assert.equal(await e(question), false);
  await press(practice);
  await press(perf);
  await until(question);
  assert.equal(await e(setup), false);
  await press("cast-decline");

  // A set that goes live by itself is never covered.
  await boot("automatic", "&key&always");
  await press(perf);
  await until("starts()===1");
  assert.equal(await e(setup), false);

  // One who just wants to play: one press, and never again by itself.
  await boot("play");
  await first();
  await key("Escape");
  await until("!" + setup);
  await press(practice);
  await press(perf);
  await until(performing);
  assert.equal(await e(setup), false);
  await shot("switch-performance");
  assert.deepEqual(edge.logs, []);
  console.log(
    "Performance setup: nothing, OBS, saved key, automatic and just play passed",
  );
} finally {
  await dispose();
}
