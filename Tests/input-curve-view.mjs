import assert from "node:assert/strict";
import { mock } from "./fake-desk.mjs";
import { openDesk, viewport } from "./view-fixture.mjs";

const { install, navigate, until, e, shot, dispose, call } =
  await openDesk("input-curves");
try {
  await install(
    mock +
      `
    window.pickup = {mode:"instant", overrides:{}, curves:{}};
    window.btn = id => document.querySelector('[data-id="' + id + '"]');
    window.byText = text => [...document.querySelectorAll('button')].find(b=>b.innerText.trim()===text);
    window.curve = selector => document.querySelector('.inputCurve '+selector);
    window.curveButton = text => [...document.querySelectorAll('.inputCurve button')].find(b=>b.innerText===text);
    const invoke = __TAURI_INTERNALS__.invoke;
    __TAURI_INTERNALS__.invoke = async (cmd,a) => {
      const r=a?.req;
      if(r?.cmd==="midi_pickup"){
        window.pickup={mode:r.mode,overrides:r.overrides,curves:r.curves};
        return;
      }
      const res=await invoke(cmd,a);
      if(r?.cmd==="midi") res.pickup=structuredClone(window.pickup);
      if(r?.cmd==="settings") for (const [key,val] of Object.entries(window.pickup)){
        res.values["pickup."+key]=structuredClone(val);
        res.defaults["pickup."+key]=key==="mode"?"instant":{};
      }
      return res;
    };
  `,
  );
  const click = async (expression) => {
    await until("!!(" + expression + ") && !(" + expression + ").disabled");
    await e("(" + expression + ").click()");
  };
  await navigate("library=20");
  await click("byText('File')");
  await click("byText('Settings…')");
  await click("btn('settings-controller')");
  await click("document.querySelector('.pickupSettings details summary')");
  await until("!!curve('.curvePoint')");
  await e(`const which=document.querySelector('.pickupSettings option[value="mix.cross"]').parentElement;
    which.value="mix.cross";which.dispatchEvent(new Event("change",{bubbles:true}));`);
  await click("curveButton('Cut')");
  await e("curve('output').scrollIntoView({block:'end'})");
  await until("!!curve('[data-fixed]')");
  assert.equal(await e("curve('[data-fixed]').disabled"), true);
  assert.deepEqual(await e("pickup.curves"), {});
  await shot("crossfader-cut");
  await click("curveButton('Apply curve')");
  await until("pickup.curves['mix.cross']?.[0]===44");
  await viewport(call, 1060, 650);
  await e("curve('output').scrollIntoView({block:'end'})");
  await e(
    "curve('.curvePoint').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))",
  );
  await until("curve('.curvePoint').ariaValueNow==='43'");
  await shot("curve-compact");
  await click("curveButton('Undo')");
  await until("curve('.curvePoint').ariaValueNow==='44'");
  await e(
    "which.value='a.fader';which.dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await click("curveButton('Fine')");
  await click("curveButton('Apply curve')");
  await until("pickup.curves['a.fader']?.[2]===30");
  assert.deepEqual(await e("pickup.curves['mix.cross']"), [44, 48, 50, 52, 56]);
  await e(
    "document.querySelector('.settingsPage').closest('dialog').querySelector('.popHead button').click()",
  );
  await until("!document.querySelector('.settingsPage')");
  await e(`const slider=document.querySelector('[data-signal=cross] input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider, '-0.8');
    slider.dispatchEvent(new Event('input',{bubbles:true}));`);
  await until("Math.abs(snap.view.board.cross + 0.12) < 0.001");
  await until("Math.abs(Number(slider.value) + 0.8) < 0.001");
  await click("btn('centerCross')");
  await until("snap.view.board.cross===0 && Number(slider.value)===0");
} finally {
  await dispose();
}
