// The real Audio panel with synthetic levels. No audio device or live room.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, e, until, shot, dispose, size } =
  await openDesk("gain");
const setup =
  mock +
  `
{
 const raw=__TAURI_INTERNALS__.invoke;
 const timing={attack_ms:250,recovery_db_s:2,hold_s:5};
 const fresh=()=>({eq:{low:0,mid:0,high:0},multiband:true,
  upward:true,lift_threshold:-22,lift_max:2,lift_ratio:1.5,lift_attack_ms:300,lift_release_ms:4,lift_makeup:0,
  compressor:true,threshold:-6,ratio:4,attack_ms:1.5,release_ms:160,makeup:0,
  limiter:true,clip:true,ceiling:-1.5,recovery_ms:120,headroom:4,rider:true,rider_max:2,response:{...timing}});
 const board=snap.view.board;
 board.output=fresh();
 Object.assign(snap.view.levels,{rider:1.25,rider_state:"cutting",limiting:0.5,compression:1.1});
 window.find=id=>document.querySelector('[data-id="'+id+'"]');
 window.commands=[];
 __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
   if(cmd!=="request"||a.req.cmd!=="control")return raw(cmd,a);
   const {op,value}=a.req.change,m=board.output;
   commands.push([op,value]);
   if(op==="rider_recovery")m.response.recovery_db_s=value;
   else if(op==="reset_output") board.output=fresh();
   else m[op]=!!value;
   snap.token++;
   return null;
 }
 window.toValue=(control,value)=>{
   const node=find(control);
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(node,String(value));
   node.dispatchEvent(new Event("input",{bubbles:true}));
 };
 window.cropped=()=>[...document.querySelectorAll("dialog, .advancedDynamics, .stripControl, .busChoices,.stripControl output,.dynamicsColumn, .processingHead")].filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+2).map(el=>el.className+" "+el.clientWidth+"/"+el.scrollWidth);
}
`;
const click = async (id) => {
  await until(`!!find("${id}")`);
  await e(`find("${id}").click()`);
};
const open = async (query) => {
  await navigate(query);
  await until('!!window.find && !!find("output-master")');
  await click("output-master");
  await until('!!find("bus-advanced")');
};
try {
  await install(setup);
  await open("library=16");
  assert.equal(await e('find("bus-threshold")===null'), true);
  assert.equal(
    await e("document.querySelector('[data-id^=response-]')===null"),
    true,
  );
  assert.equal(await e('find("rider-status").innerText'), "Reducing gain");
  await shot("gain-summary");
  assert.deepEqual(await e("commands"), []);
  await click("bus-advanced");
  await until('find("bus-rider-attack")?.value==="250"');
  assert.equal(await e('find("bus-rider-hold").value'), "5");
  await e('toValue("bus-rider-recovery",1.5)');
  await until("snap.view.board.output.response.recovery_db_s===1.5");
  await shot("gain-exact");
  await click("bus-advanced");
  await click("bus-advanced");
  await until('find("bus-rider-recovery")?.value==="1.5"');
  await e(
    'find("bus-rider-recovery").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))',
  );
  await until("snap.view.board.output.response.recovery_db_s===2");
  assert.deepEqual(await e("commands"), [
    ["rider_recovery", 1.5],
    ["rider_recovery", 2],
  ]);
  await click("bus-limiter");
  await until('!!find("limiter-cancel")');
  assert.equal(await e("snap.view.board.output.limiter"), true);
  await click("limiter-cancel");
  await until('!find("limiter-cancel")');
  assert.equal(await e("snap.view.board.output.limiter"), true);
  await click("bus-limiter");
  await click("limiter-confirm");
  await until('!!find("enable-limiter")');
  assert.equal(await e('find("bus-rider").disabled'), true);
  await click("enable-limiter");
  await until('!find("bus-rider").disabled');
  await click("bus-rider");
  await until('!find("rider-status")');
  assert.equal(await e("snap.view.board.output.limiter"), true);
  await click("bus-reset");
  await until('!!find("rider-status")');
  await until(
    'find("bus-lift-max")?.value==="2" && find("bus-rider-max")?.value==="2" && !!document.querySelector(".splitReadings")',
  );
  await click("bus-upward");
  await click("bus-full");
  await until(
    '!find("bus-lift-threshold")&&!document.querySelector(".splitReadings")',
  );
  await click("bus-upward");
  await click("bus-split");
  await until(
    '!!find("bus-lift-threshold")&&!!document.querySelector(".splitReadings")',
  );
  for (const [w, h] of [
    [1440, 900],
    [930, 640],
    [760, 630],
  ]) {
    await size(w, h);
    assert.deepEqual(await e("cropped()"), [], "controls at " + w);
  }
  await size(1000, 745);
  await open("library=16&text=150");
  await click("bus-advanced");
  await until('!!find("bus-headroom")');
  await shot("gain-large");
  assert.deepEqual(await e("cropped()"), [], "large type");
  console.log(
    "Auto gain, custom response, peak confirmation, routing, reset and compact panels passed.",
  );
} finally {
  await dispose();
}
