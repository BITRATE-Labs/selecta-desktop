// Disposable desk and a simulated microphone. No actual input device opened.
import assert from "node:assert/strict";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const fixture =
  mock +
  `;
{
 const prior=window.__TAURI_INTERNALS__.invoke;
 window.onAir=[];
 snap.audio.choice.microphone="Loopback";
 window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
   if(cmd==="request"&&args.req.cmd==="local_audio"&&args.req.name==="mic"){
     const value=args.req.value;
     onAir.push(value);
     snap.audio.local.mic=value;
     snap.token++;
     return;
   }
   return prior(cmd,args);
 };
}
`;
const suite = viewFixture("shortcuts", process.argv[2]);
const { server, edge, call, e, size, shot } = await openWindow(suite);
const until = waitForDesk(edge, {
  attempts: 105,
  picture: "shortcut-timeout",
  log: true,
  details: () =>
    e(
      'JSON.stringify({calls:onAir,keys:document.querySelector(".shortcutEditor")?.innerText.slice(0,450),settings:!!document.querySelector(".settingsPage"),dialogs:[...document.querySelectorAll("dialog[open]")].map(d=>d.ariaLabel)})',
    ),
});
const sendKey = async (type, key, code, modifiers = 0, extra = {}) => {
  await call("Input.dispatchKeyEvent", {
    type,
    key,
    code,
    modifiers,
    ...extra,
  });
  await delay(50);
};
const down = (...args) => sendKey("rawKeyDown", ...args);
const up = (...args) => sendKey("keyUp", ...args);
const key = async (...args) => {
  await down(...args);
  await up(...args);
};
const escape = () => key("Escape", "Escape", 0, { windowsVirtualKeyCode: 27 });
const elem = (q) => "document.querySelector(" + JSON.stringify(q) + ")";
async function click(q) {
  const selector = elem(q);
  await until("!!" + selector + "&&!" + selector + ".disabled");
  await e(selector + ".focus();" + selector + ".click()");
  await delay(90);
}
const bind = (id) => click("[data-id=bind-" + id + "]");
const value = (k) =>
  "JSON.parse(localStorage.getItem('test.settings')).values[" +
  JSON.stringify(k) +
  "]";
const open = async () => {
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=20&playing`,
  });
  await until(
    '!!document.querySelector(".mixer")&&!!document.querySelector("[data-id=enable-mic]")',
  );
};
const settings = "!!document.querySelector('.settingsPage')";
const editor = "!!document.querySelector('.shortcutEditor')";
try {
  await installDesk(call, fixture, 1280, 745);
  await open();
  await key("?", "Slash", 8);
  await click("[data-id=edit-shortcuts]");
  await until(editor);
  assert.equal(await e("document.querySelectorAll('.keyRow').length"), 44);
  await bind("audience");
  await key("F8", "F8");
  await until(
    'document.querySelector(".keyRow [role=alert]")?.innerText.includes("Room chat")',
  );
  await shot("conflict");
  await escape();
  await until(
    editor + "&&!document.querySelector('.bindKey[aria-pressed=true]')",
  );
  await bind("audience");
  await key("p", "KeyP", 2);
  await until(value("shortcut.audience") + '==="Ctrl+KeyP"');
  await bind("settings");
  await key("y", "KeyY", 2);
  await until(
    "document.querySelector('.keyRow [role=alert]')?.innerText.includes('unavailable')",
  );
  await key("g", "KeyG", 2);
  await until(value("shortcut.settings") + '==="Ctrl+KeyG"');
  await click("[data-id=voice-style-toggle]");
  await until(value("voice.style") + '==="toggle"');
  await shot("keyboard");
  await size(390, 676);
  await delay(120);
  await shot("keyboard-narrow");
  assert.ok(
    await e(
      "[...document.querySelectorAll('dialog[open],.keyRows,.keyRow')].every(n=>n.scrollWidth<=n.clientWidth+1)",
    ),
  );
  await size(1280, 745);
  await bind("deckCueLeft");
  await key("t", "KeyT");
  await until(value("shortcut.deckCueLeft") + '==="KeyT"');
  await escape();
  await until("!" + editor);
  await key(",", "Comma", 2);
  assert.ok(!(await e(settings)));
  await key("g", "KeyG", 2);
  await until(settings);
  await click("[data-id=keyboard] button");
  await until(editor);
  await escape();
  await until("!" + editor);
  if (await e(settings)) await escape();
  await until("!" + settings);
  await open();
  await key("g", "KeyG", 2);
  await until(settings);
  await key("g", "KeyG", 2);
  await until("!" + settings);
  await e("sent.length=0;document.activeElement.blur()");
  await down("T", "KeyT", 8);
  await up("Shift", "ShiftLeft");
  await up("t", "KeyT");
  await until('sent.filter(r=>r.change.op.startsWith("cue_")).length===2');
  assert.deepEqual(
    await e(
      'sent.filter(r=>r.change.op.startsWith("cue_")).map(r=>[r.change.op,r.change.side])',
    ),
    [
      ["cue_on", 2],
      ["cue_off", 2],
    ],
  );
  // Neither typing nor an agent dispatch can go on air.
  await e("document.querySelector('input[aria-label=Search]').focus()");
  await key("p", "KeyP", 2);
  await e(
    'document.activeElement.blur();window.dispatchEvent(new KeyboardEvent("keydown",{ctrlKey:true,code:"KeyP",key:"p"}))',
  );
  assert.deepEqual(await e("onAir"), []);
  await down("p", "KeyP", 2);
  await down("p", "KeyP", 2, { autoRepeat: true });
  await until("snap.audio.local.mic===2");
  await up("Control", "ControlLeft");
  await until("snap.audio.local.mic===0");
  await up("p", "KeyP");
  assert.deepEqual(await e("onAir"), [2, 0]);
  await down("p", "KeyP", 2);
  await e("window.dispatchEvent(new Event('blur'))");
  await until("snap.audio.local.mic===0");
  await up("p", "KeyP");
  await key("?", "Slash", 8);
  await click("[data-id=edit-shortcuts]");
  await click("[data-id=audience-style-toggle]");
  await click('[aria-label="Clear Settings"]');
  await until(value("shortcut.settings") + '===""');
  await click('[aria-label="Reset Settings"]');
  await until(value("shortcut.settings") + "==null");
  await escape();
  await until("!" + editor);
  await key("p", "KeyP", 2);
  await until("snap.audio.local.mic===2");
  await key("p", "KeyP", 2);
  await until("snap.audio.local.mic===0");
  assert.deepEqual(await e("onAir"), [2, 0, 2, 0, 2, 0]);
  await key(",", "Comma", 2);
  await until(settings);
  assert.deepEqual(
    edge.logs.filter((l) => /Exception|TypeError/.test(l)),
    [],
  );
} finally {
  await suite.removeWithRetries(edge, server);
}
