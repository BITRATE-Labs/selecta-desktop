// Exercise controller setup from a solo desk without a MIDI device.
import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk, viewport } from "./view-fixture.mjs";

const { call, install, navigate, until, e, shot, dispose } =
  await openDesk("midi-settings");
try {
  await install(
    mock +
      `
    const invokeDesk = __TAURI_INTERNALS__.invoke;
    window.btn = id => document.querySelector('[data-id="' + id + '"]');
    window.byText = text => [...document.querySelectorAll('button')].find(b=>b.innerText.includes(text));
    window.mappingTest = { session:null, ports:[{id:"input",label:"MIDI controller"}], bindings:{}, factory:{}, flx:[], selected:[0,1], layout:{left:[1,3],right:[2,4]} };
window.mappingScans=0;
    let mapTicket=0;
    window.turn=null;
    window.knobs={automatic:true,feedback:true,ticks:3600,rim_gain:100,platter_gain:100,jog_dead_zone:0};
    window.editJog=(key,value)=>{
      const n=btn("jog-"+key);
      n.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(n,value);
      n.dispatchEvent(new Event("input",{bubbles:true}));
      queueMicrotask(()=>n.blur());
    };
    __TAURI_INTERNALS__.invoke=async (cmd,a)=>{
      const r=a?.req, cfg=window.mappingTest;
      if(r?.cmd==="midi_options") { Object.assign(knobs,r.settings);return; }
      if(r?.cmd==="calibrate"){
        if(r.action==="use") knobs.ticks=Math.abs(turn.ticks);
        window.turn=r.action==="start"?{side:0,ticks:-2400}:null;
        return;
      }
      if (r?.cmd==="binding") {
        if(r.action==="select"||r.action==="open") cfg.session={ target:r.target||"", source:"", ticket:++mapTicket, listening:r.listen??!!r.target };
        if (r.action==="close") cfg.session=null;
        if (r.action==="keep_profile" || r.action==="use_profile") { window.mapChoice=r.action; window.offer=false; }
if(r.action==="status")return structuredClone({ports:cfg.ports,session:cfg.session});
const value=structuredClone(cfg);
value.bindings=new Proxy(value.bindings,{ownKeys(bindings) {
window.mappingScans++;return Reflect.ownKeys(bindings);
}});
return value;
      }
      const res=await invokeDesk(cmd,a);
      if (r?.cmd==="snapshot" && window.offer) res.controller_review=9;
      if (r?.cmd==="midi") {
        res.profile={device:"Test input",model:"FLX10",turn:window.turn};
        res.settings={...knobs};
        res.mapping.routing={layout:cfg.layout,slots:[0,1,2,3],active:[0,1]};
        if (window.offer) res.mapping.upgrade={model:"XDJ-AZ",port:"input",ticket:9,changes:[{target:"a.loop",native:"a.bankhot",status:144,number:34,reverse:false}]};
      }
      return res;
    };
  `,
  );
  const click = async (expr) => {
    await until("!!(" + expr + ") && !(" + expr + ").disabled");
    await e("(" + expr + ").click()");
  };
  const press = (id) => click("btn(" + JSON.stringify(id) + ")");
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await navigate("library=20&flx");
  await click("byText('File')");
  await click("byText('Settings…')");
  await press("settings-controller");
  await click("btn('controller.settings')?.querySelector('button')");
  await click("btn('flx-profile')?.querySelector('summary')");
  await viewport(call, 1060, 650);
  await e("btn('jog-rim_gain').scrollIntoView({block:'center'})");
  await e("editJog('rim_gain',50)");
  await until("knobs.rim_gain===50");
  await e("editJog('platter_gain',125)");
  await until("knobs.platter_gain===125");
  await e("editJog('jog_dead_zone',2)");
  await until("knobs.jog_dead_zone===2");
  await e("editJog('platter_gain',301)");
  await until("btn('jog-platter_gain').value==='125'");
  assert.deepEqual(
    await e(
      "[knobs.rim_gain,knobs.platter_gain,knobs.jog_dead_zone,knobs.ticks]",
    ),
    [50, 125, 2, 3600],
  );
  assert.equal(
    await e(
      "[...document.querySelectorAll('.jogAxis,.jogTuning,.calibrate')].every(n=>n.offsetWidth>0 && n.scrollWidth<=n.clientWidth+1)",
    ),
    true,
  );
  await shot("jog-settings");
  await press("flx-measure");
  await until("btn('learn-on-decks').disabled");
  await press("flx-use");
  await until(
    "btn('flx-ticks')?.value==='2400' && !btn('learn-on-decks').disabled",
  );
  await viewport(call, 1440, 900);
  await press("learn-next-left");
  await until("btn('mapping-label')?.innerText === 'Next deck on left'");
  assert.equal(await e("!!document.querySelector('.settingsPage')"), false);
  await until("!!btn('target-a.play')");
  assert.equal(
    await e("btn('target-a.play').classList.contains('round')"),
    false,
  );
  await shot("next-left");
  await press("map-next-right");
  await until("mappingTest.session?.target==='mix.nextright'");
  assert.equal(await e("!!document.querySelector('.mapZones')"), false);
  await press("binding-mix.selectleft3");
  await until("mappingTest.session?.target==='mix.selectleft3'");
  assert.equal(await e("!!btn('binding-mix.selectleft2')"), false);
  await e(
    "btn('target-c.play').dispatchEvent(new MouseEvent('mouseover', {bubbles:true}))",
  );
  await until("btn('target-a.play').classList.contains('matching')");
  assert.deepEqual(
    await e(
      "[...document.querySelectorAll('.mapPick.matching')].map(b=>b.dataset.id).sort()",
    ),
    ["target-a.play", "target-c.play"],
  );
  await press("target-c.play");
  await until("mappingTest.session?.target==='left.play'");
  assert.equal(await e("btn('map-unlink').innerText"), "Unlink deck 3");
  assert.equal(
    await e("btn('target-b.play').getAttribute('aria-pressed')"),
    "false",
  );
  assert.equal(
    await e("btn('target-a.play').getAttribute('aria-pressed')"),
    "true",
  );
  await shot("left-play");
  await press("map-unlink");
  await until("mappingTest.session?.target==='c.play'");
  assert.equal(
    await e("btn('target-a.play').getAttribute('aria-pressed')"),
    "false",
  );
  await press("map-link");
  await until("mappingTest.session?.target==='left.play'");
  await press("target-d.padhold1");
  await until("mappingTest.session?.target==='right.padhold1'");
  await press("target-b.fader");
  await until("mappingTest.session?.target==='b.fader'");
  // A status poll contains only ports and the current session. Hot plugging must
  // replace the built-in mapping without an explicit rescan.
  await e(`Object.assign(mappingTest,{
 ports:[{id:'other',label:'Replacement input'}], flx:['other'],
 factory:{'a.play':[144,0],'a.sync':[144,31],'b.sync':[145,31]},
 bindings:{'c.play':{port:'other',status:144,number:31}},
});`);
  await until("btn('binding-a.play')?.innerText.includes('Replacement input')");
  assert.equal(await e("!!btn('binding-a.sync')"), false);
  assert.equal(await e("!!btn('binding-b.sync')"), true);
  await e("window.mappingScans=0");
  for (const [id, side] of [
    ["b", "Right"],
    ["a", "Left"],
  ]) {
    await e(
      `btn('target-${id}.play').dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`,
    );
    await until(
      `document.querySelector('.mapHint').textContent.startsWith('${side}')`,
    );
  }
  assert.equal(
    await e("window.mappingScans"),
    0,
    "hover rescanned the binding table",
  );
  await press("binding-b.sync");
  await until("mappingTest.session?.target==='b.sync'");
  await press("learn-done");
  await until("!document.querySelector('.mapDesk')");
  await e("window.offer=true");
  await until("!!btn('use-bindings')");
  assert.equal(await e("btn('use-bindings').disabled"), false);
  await shot("upgrade");
  await press("keep-bindings");
  await until("window.mapChoice==='keep_profile' && !btn('use-bindings')");
  console.log(
    "Settings, Learn next, side and deck controls and solo profile review passed",
  );
} catch (error) {
  await shot("failed");
  console.error(await e("document.body.innerText.slice(-480)"));
  throw error;
} finally {
  await dispose();
}
