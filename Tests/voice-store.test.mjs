// The voice chat rules between the screens, the call and the devices, with a
// pretend call and pretend sound. The real ones are in Tests/voice-loopback.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const lab = (globalThis.lab = {
  keys: { key: [false, 0], pad: [false, 0], mute: 0 },
  stalled: false,
  calls: [],
});
const fakes = {
  "./api": `export const complain=()=>{};
export const send=async(cmd)=>{if(cmd!=="voice_key")return;
  while(lab.stalled)await new Promise(r=>setTimeout(r,10));return structuredClone(lab.keys)};`,
  "./flags": `export const on=()=>false;`,
  "./voice-audio": `export const canPickOutput=()=>true;export const voiceDevices=async()=>[];
export class VoiceAudio{report={open:false,loud:false};barred=false;playing=false;opened=0;
constructor(){lab.audio=this}
get track(){return this.mic?{}:null}
bar(on){if(on===this.barred)return;this.barred=on;if(on)this.playing=false}
async setOutput(){this.playing=!this.barred}
async openMic(d){this.opened++;await lab.slow;this.mic=d??{id:"m",label:"Mic"};return true}
closeMic(){this.mic=undefined}
hearBack(on){this.testing=on}
mute(){}renew(){}setLevels(){}setGate(){}blip(){}close(){}}`,
  "./voice-call": `export const absent=6000;export const voiceMail=async()=>({signals:[]});
export class VoiceCall{links=new Map();state="in";tracks=0;
constructor(room,audio,on){this.audio=audio;this.on=on;lab.calls.push(this)}
start(){}sync(){}setLevel(){}setFlags(m,d){this.flags=[m,d]}useMic(){this.sends=!!this.audio.track}
stop(r=""){this.on.finish(r)}}`,
};
globalThis.window = Object.assign(new EventTarget(), {
  __TAURI_INTERNALS__: {},
  labInput: true,
  setInterval: (f, ms) => setInterval(f, ms).unref(),
  clearInterval,
  setTimeout,
  clearTimeout,
});
globalThis.document = { querySelectorAll: () => [] };
globalThis.RTCPeerConnection = globalThis.AudioWorkletNode = class {};
Object.defineProperty(globalThis, "navigator", {
  value: { mediaDevices: { getUserMedia() {} } },
});
const saved = new Map();
globalThis.localStorage = {
  getItem: (k) => saved.get(k) ?? null,
  setItem: (k, v) => saved.set(k, v),
};
const { outputFiles } = await build({
  entryPoints: [resolve("src/voice-store.ts")],
  bundle: true,
  write: false,
  format: "esm",
  plugins: [
    {
      name: "pretend",
      setup(b) {
        b.onResolve({ filter: /^\.\// }, ({ path }) =>
          path in fakes ? { path, namespace: "pretend" } : undefined,
        );
        b.onLoad({ filter: /.*/, namespace: "pretend" }, ({ path }) => ({
          contents: fakes[path],
        }));
      },
    },
  ],
});
const v = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const dj = (role) => ({
  role,
  name: role,
  connected: true,
  live: true,
  access: "member",
  build: { network: { minor: 12 } },
});
const room = {
  online: true,
  role: "dj-1",
  public_id: "lab",
  group: { network: { minor: 12 }, people: [dj("dj-1"), dj("dj-2")] },
};
const see = (main, asio, aside) =>
  v.voiceSnapshot({
    room,
    controller_aside: aside,
    audio: { choice: { main, asio } },
    voice_keys: lab.keys,
  });
/** In a call with push to talk, music on the speakers and no key pressed. */
async function join(patch = {}) {
  if (v.call) v.leave();
  lab.stalled = false;
  lab.keys = { key: [false, 0], pad: [false, 0], mute: 0 };
  see("Speakers");
  v.change({
    ready: true,
    listen: false,
    mode: "push",
    style: "hold",
    tail: 0,
    output: { id: "h", label: "Headphones (USB Audio) (1234:abcd)" },
    mic: { id: "m", label: "Mic" },
    ...patch,
  });
  await v.join();
  await delay(80);
}
const allow = () => lab.audio.allow();
const hold = async (from = "key") => {
  lab.keys[from] = [true, lab.keys[from][1] + 1];
  see("Speakers");
  await delay(80);
  assert.equal(allow(), "talk");
};
const crowd = "Headphones (USB Audio)";

test("a held key talks on through a lost poll and another device", async () => {
  await join();
  await hold();
  v.call.on.reconnecting();
  assert.equal(allow(), "talk", "one failed poll cut the sentence");
  lab.audio.moved(false);
  assert.equal(allow(), "talk", "an unrelated device cut the sentence");
  lab.audio.moved(true);
  assert.equal(allow(), "off", "a lost device left it open");
});
test("a key that cannot be seen counts as let go, then holds again", async () => {
  await join();
  await hold();
  lab.stalled = true;
  await delay(700);
  assert.equal(allow(), "off", "a stall left the mic open");
  lab.stalled = false;
  await delay(80);
  assert.equal(allow(), "talk");
});
test("letting go needs no snapshot of the desk", async () => {
  await join();
  await hold("pad");
  lab.keys.pad = [false, lab.keys.pad[1]];
  await delay(80);
  assert.equal(allow(), "off");
});
test("joining asks first when the crowd would hear it", async () => {
  await join();
  v.leave();
  see(crowd);
  await v.join();
  assert.equal(v.call, undefined, "joined with friends in the main output");
  assert.equal(v.sheet, "join");
  await v.join(true);
  assert.ok(v.call && lab.audio.playing, "the DJ said it is fine");
  // Asked once, until the main output moves.
  v.leave();
  await v.join();
  assert.ok(v.call);
});
test("main moving to the headphones silences friends at once", async () => {
  await join();
  assert.ok(lab.audio.playing);
  see(crowd);
  assert.ok(lab.audio.barred && !lab.audio.playing);
  assert.match(v.trouble(), /crowd/);
  // While another output opens, main is empty for a moment.
  see("");
  assert.ok(lab.audio.barred);
  await v.playToCrowd();
  assert.ok(lab.audio.playing);
  see("Speakers");
  see(crowd);
  assert.ok(!lab.audio.playing, "an old yes was used again");
  see("", { mic: null });
  await delay(5);
  assert.ok(lab.audio.playing && !v.trouble());
});
test("picking the crowd's output during a call stays silent", async () => {
  await join();
  v.change({ output: { id: "s", label: "Speakers" } });
  await v.openOutput();
  assert.ok(lab.audio.barred && !lab.audio.playing);
});
test("just listen closes the mic, and only the screen opens one", async () => {
  await join();
  assert.ok(lab.audio.track);
  v.justListen();
  assert.equal(lab.audio.track, null);
  assert.equal(v.call.sends, false);
  assert.deepEqual(v.call.flags, [true, false]);
  const { opened } = lab.audio;
  lab.keys.mute++;
  see("Speakers");
  await delay(80);
  assert.equal(lab.audio.opened, opened, "the controller opened a mic");
  assert.equal(v.settings.listen, true);
  await v.setMuted(false);
  assert.ok(lab.audio.track && !v.settings.listen);
  lab.keys.mute++;
  see("Speakers");
  await delay(80);
  assert.equal(v.talk.muted, true, "the controller's Mute does nothing");
});
test("just listen wins over a mic that is still opening", async () => {
  await join({ listen: true });
  let done;
  lab.slow = new Promise((ok) => (done = ok));
  v.change({ listen: false });
  const opening = v.openMic();
  v.justListen();
  done();
  await opening;
  lab.slow = undefined;
  assert.equal(lab.audio.track, null);
});
test("joining ends a mic test, so friends hear the call", async () => {
  await join();
  v.leave();
  v.openSheet("join");
  v.sound();
  await v.openMic();
  lab.audio.hearBack(true);
  await v.join(true);
  assert.ok(v.call && !v.sheet);
  assert.equal(lab.audio.testing, false, "friends hear nothing");
});
test("a controller tool ends press on, press off, and keeps a real hold", async () => {
  await join({ style: "toggle" });
  await hold("pad");
  see("Speakers", undefined, true);
  assert.equal(allow(), "off", "the mic stayed open under MIDI Learn");
  see("Speakers");
  await join();
  await hold();
  see("Speakers", undefined, true);
  assert.equal(allow(), "talk");
  see("Speakers");
});
test("nothing is left running", () => v.leave());
