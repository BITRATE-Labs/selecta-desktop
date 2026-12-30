// Voice chat for the whole window: one call, its settings, keys and rings.
// The screens in voice.tsx read it and never own a device.
import { useSyncExternalStore } from "react";
import { complain, send, type Person, type Role, type Snapshot } from "./api";
import { on } from "./flags";
import { canPickOutput, VoiceAudio, voiceDevices } from "./voice-audio";
import { absent, VoiceCall, voiceMail, type Inbox } from "./voice-call";
import { acceptableSignal, ringSize, voiceRoster } from "./voice-policy";
import {
  loadVoice,
  currentVoice,
  sameDevice,
  saveVoice,
  type VoiceSettings,
} from "./voice-settings";
import { backgroundKey, hit } from "./keyboard-bindings";
import { getKeymap, onPickingChange, picking } from "./shortcuts";
import { listenForActivation } from "./shortcut-input";
import { Presses, Talk } from "./voice-talk";
import { seen as seenSettings, subscribeSettings } from "./settings-store";
import { same } from "./settings-values";

const desktop = "__TAURI_INTERNALS__" in window;
export const voiceSupported =
  typeof RTCPeerConnection !== "undefined" &&
  typeof AudioWorkletNode !== "undefined" &&
  !!navigator.mediaDevices?.getUserMedia;
// Addresses only. No sound passes through it. Rehearsals stay on this computer.
const servers: RTCIceServer[] =
  "labInput" in window ? [] : [{ urls: "stun:stun.cloudflare.com:3478" }];
/** Opening a microphone starts with the DJ's own hand, never an agent's. */
export const byHand = (e: { nativeEvent: Event }) =>
  e.nativeEvent.isTrusted || "labInput" in window;

export let settings = loadVoice();
export let call: VoiceCall | undefined;
let audio: VoiceAudio | undefined;
export const talk = new Talk(settings);
export let notice = "";
/** Which screen is open. `join` asks for the first setup. */
export let sheet: "" | "join" | "settings" = "";
let room: Snapshot["room"];
let revision = 0;
const listeners = new Set<() => void>();
const refresh = () => {
  revision++;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useVoice = () => useSyncExternalStore(subscribe, () => revision);

export const gateSettings = (s: VoiceSettings) => ({
  threshold: s.automatic ? null : s.threshold,
  hang: s.hang,
  gain: s.gain,
});
export function openSheet(which: typeof sheet) {
  sheet = which;
  if (which) dismissVoiceInvite();
  if (which === "settings") seenSettings("voice");
  if (!which) {
    audio?.hearBack(false);
    if (!call) dropAudio();
  }
  refresh();
}
export function warn(text: string) {
  notice = text;
  refresh();
}

// --- Sound, shared by the setup sheet and the call -----------------------

export function sound() {
  if (audio) return audio;
  audio = new VoiceAudio(gateSettings(settings));
  audio.changed = refresh;
  audio.moved = (lost) => {
    if (lost) talk.release();
    else talk.settle();
    // It comes back muted. Unmute opens it again.
    if (call && !audio?.mic && !settings.listen) setMuted(true, false);
    refresh();
  };
  audio.allow = () =>
    audio?.testing || !call
      ? settings.mode === "voice"
        ? "voice"
        : "talk"
      : talk.allow(
          performance.now(),
          desktop && performance.now() - keysAt > 500,
        );
  audio.setLevels(settings.volume, false);
  return audio;
}
export const heardSound = () => audio;
function dropAudio() {
  audio?.close();
  audio = undefined;
}
export const speakerMessage =
  "Couldn’t open those headphones. Pick another output.";
/** The main output, whether friends would play on it too, and the one where
 * the DJ said that is fine: at home there may be no crowd. */
let main = "";
let accepted = "";
export const crowdHears = () =>
  canPickOutput() &&
  !!settings.output &&
  sameDevice(settings.output.label, main);
const guard = () => audio?.bar(!!call && crowdHears() && accepted !== main);
export function playToCrowd() {
  accepted = main;
  return openOutput();
}
export async function openOutput() {
  try {
    guard();
    await sound().setOutput(settings.output);
    if (notice === speakerMessage) warn("");
    return true;
  } catch {
    warn(speakerMessage);
    return false;
  }
}
export async function openMic() {
  const a = sound();
  const opened = await a.openMic(settings.mic, settings.noise);
  if (audio !== a) return false;
  // "Just listen" was chosen while it opened.
  if (settings.listen) a.closeMic();
  if (opened && a.mic && a.mic.id !== settings.mic?.id) change({ mic: a.mic });
  call?.useMic();
  return opened;
}
/** Names stay hidden in a browser until a microphone was allowed once. */
export async function showDevices() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const track of stream.getTracks()) track.stop();
}

export function change(patch: Partial<VoiceSettings>) {
  const next = { ...settings, ...patch };
  saveVoice(next, patch);
  applySettings(next);
}
subscribeSettings(() => {
  applySettings(settings);
  if (call) watchKey();
});
function applySettings(source: VoiceSettings) {
  const before = settings;
  const next = currentVoice(source);
  if (same(before, next)) return;
  // An explicit unmute is required before voice activity can transmit.
  if (call && before.mode !== next.mode && next.mode === "voice")
    void setMuted(true, false);
  settings = next;
  talk.set(settings);
  audio?.setGate(gateSettings(settings));
  audio?.setLevels(settings.volume, talk.deaf);
  if (
    before.key !== next.key ||
    before.style !== next.style ||
    before.mode !== next.mode ||
    before.anywhere !== next.anywhere
  ) {
    focused.cancel();
    talk.release();
    if (call) watchKey(true);
  }
  refresh();
}

// --- People --------------------------------------------------------------

export const personKey = (p: Pick<Person, "name" | "profile">) =>
  p.profile?.id ?? "name:" + p.name;
export const levelOf = (p: Pick<Person, "name" | "profile">) =>
  settings.people[personKey(p)] ?? { volume: 1, muted: false };
export function setLevel(
  p: Person,
  patch: Partial<{ volume: number; muted: boolean }>,
) {
  change({
    people: {
      ...settings.people,
      [personKey(p)]: { ...levelOf(p), ...patch },
    },
  });
  call?.setLevel(p.role);
}
const personOf = (id: Role) => room?.group?.people.find((p) => p.role === id);

// While you are not in voice, this shows who is. It sends nothing.
const seen = new Map<Role, number>();
let presenceEpoch = 0;
let alreadyInvited = false;
let inviteTimer: number | undefined;
export let voiceInvite = false;
export function dismissVoiceInvite() {
  if (!voiceInvite) return;
  voiceInvite = false;
  window.clearTimeout(inviteTimer);
  refresh();
}
function clearPresence() {
  presenceEpoch++;
  seen.clear();
  alreadyInvited = false;
  dismissVoiceInvite();
}
export function inVoice(role: Role) {
  return call ? role === room?.role || !!call.links.get(role) : seen.has(role);
}
export const voiceCount = () =>
  room?.group?.people.filter((p) => inVoice(p.role)).length ?? 0;
let peeking = false;
async function peek() {
  if (
    peeking ||
    call ||
    joining ||
    !voiceSupported ||
    !voiceRoster(room)?.length
  )
    return;
  peeking = true;
  const epoch = presenceEpoch;
  let mail: Inbox | undefined;
  try {
    mail = await voiceMail({});
  } catch {
    /* The room is away. */
  } finally {
    peeking = false;
  }
  if (epoch !== presenceEpoch || call || joining) return;
  const roster = new Set(voiceRoster(room)?.map((p) => p.role));
  if (mail && mail.me !== room?.role) return;
  const now = performance.now();
  const before = [...seen.keys()].join();
  for (const [id, s] of mail?.signals ?? [])
    if (
      roster.has(id) &&
      mail?.peers.includes(id) &&
      acceptableSignal(s, "") &&
      s.kind === "hello"
    )
      seen.set(id, now);
  for (const [id, last] of seen)
    if (now - last >= absent || !roster.has(id)) seen.delete(id);
  if (!seen.size) {
    dismissVoiceInvite();
    alreadyInvited = false;
  } else if (!alreadyInvited) {
    alreadyInvited = true;
    if (!sheet) {
      voiceInvite = true;
      inviteTimer = window.setTimeout(dismissVoiceInvite, 10000);
    }
  }
  if ([...seen.keys()].join() !== before) refresh();
}
window.setInterval(() => void peek(), 2000);

// --- Joining and leaving -------------------------------------------------

/** Confirm the first join in each public room, even with saved devices. */
const told = new Set<string>();
const isPublic = () => room?.group?.settings?.listed === "Listed";
const roomKey = () => room?.public_id ?? room?.invite ?? "";
let joining = false;
/** Unmuted OBS sources that record this computer's sound. */
export let captures: string[] = [];
const listCaptures = () =>
  desktop && on("stage")
    ? send<string[]>("obs_control", { action: "captures" }).then(
        (list) => list ?? [],
        () => [],
      )
    : Promise.resolve([]);
/** One press, once it has been set up. */
export async function join(confirmed = false) {
  if (call || joining || !room || !voiceRoster(room)) return;
  dismissVoiceInvite();
  joining = true;
  notice = "";
  captures = await listCaptures();
  if (
    !confirmed &&
    (!settings.ready ||
      (isPublic() && !told.has(roomKey())) ||
      (captures.length && !told.has("obs")) ||
      (crowdHears() && accepted !== main))
  ) {
    joining = false;
    return openSheet("join");
  }
  if (captures.length) told.add("obs");
  if (crowdHears()) accepted = main;
  try {
    const a = sound();
    talk.release();
    talk.deaf = false;
    // Voice activity never starts by sending the room.
    talk.muted = settings.mode === "voice" || settings.listen;
    a.mute(talk.silent);
    if (settings.listen) a.closeMic();
    const [ready] = await Promise.all([
      openOutput(),
      settings.listen || a.track ? undefined : openMic(),
    ]);
    // Without a microphone you still listen. Unmute tries it again.
    if (!a.track) talk.setMuted(true);
    if (!ready || !room || !voiceRoster(room)) {
      if (!sheet) dropAudio();
      if (!ready && !confirmed) openSheet("join");
      return;
    }
    if (isPublic()) told.add(roomKey());
    clearPresence();
    alreadyInvited = true;
    call = new VoiceCall(
      room,
      a,
      {
        refresh,
        reconnecting: () => talk.settle(),
        met: (_, here) => {
          if (settings.sounds) audio?.blip(here ? "join" : "leave");
        },
        level: (id) => {
          const p = personOf(id);
          return p ? levelOf(p) : { volume: 1, muted: false };
        },
        finish: (reason) => {
          call = undefined;
          stopKey();
          window.clearInterval(painter);
          clearRings();
          dropAudio();
          sheet = "";
          notice = reason;
          refresh();
          if (reason) complain(reason);
        },
      },
      servers,
    );
    // Joining closes the setup, so its mic test ends here too. Until it does,
    // friends hear nothing.
    a.hearBack(false);
    sheet = "";
    apply();
    call.start();
    // Main may have moved here while this opened.
    guard();
    watchKey();
    if (desktop) void readKeys(call);
    painter = window.setInterval(paint, 100);
    change({ ready: true });
  } finally {
    joining = false;
    refresh();
  }
}
export const leave = () => call?.stop();
window.addEventListener("pagehide", leave);

// --- Talking -------------------------------------------------------------

// A device can take seconds to open. A later Mute or Deafen, including
// Just listen, must still hold when the DJ goes off air.
let muteChange = 0;
export async function setMuted(muted: boolean, tone = true) {
  if (!call || !audio) return;
  const request = ++muteChange;
  if (!muted && !audio.track) {
    if (settings.listen) change({ listen: false });
    if (!(await openMic()) || !call || !audio?.track || request !== muteChange)
      return refresh();
  }
  talk.setMuted(muted);
  apply();
  if (tone && settings.sounds) audio.blip(muted ? "off" : "on");
}
/** Never opens a microphone, and closes one that is open. */
export function justListen() {
  change({ listen: true });
  if (call) void setMuted(true, false);
  audio?.closeMic();
  call?.useMic();
  refresh();
}
export function setDeaf(deaf: boolean) {
  muteChange++;
  talk.setDeaf(deaf);
  apply();
}
function apply() {
  audio?.mute(talk.silent);
  audio?.setLevels(settings.volume, talk.deaf);
  audio?.renew();
  call?.setFlags(talk.muted || talk.onAir || !audio?.track, talk.deaf);
  refresh();
}
/** Shown for a moment when Talk is pressed while muted. */
export let blocked = false;
let unblock = 0;
export function press(from: string) {
  if (!call || talk.onAir) return;
  if (!talk.down(from)) {
    blocked = true;
    window.clearTimeout(unblock);
    unblock = window.setTimeout(() => {
      blocked = false;
      refresh();
    }, 1500);
    return refresh();
  }
  audio?.renew();
  if (settings.style === "toggle" && settings.sounds)
    audio?.blip(talk.allow(performance.now()) === "talk" ? "on" : "off");
  refresh();
}
export function letGo(from: string) {
  talk.up(from, performance.now());
  audio?.renew();
  refresh();
}
export const talking = () =>
  !!call && !talk.silent && !!audio?.report.open && !audio.testing;

// The key. Selecta for Windows looks for it, also behind other windows. A
// browser hears it only while this page has the focus.
let watched: string | null = null;
let keyRevision = 0;
function watchKey(force = false) {
  const key = settings.key;
  const enabled =
    desktop &&
    settings.mode === "push" &&
    !picking() &&
    backgroundKey(key) &&
    hit(getKeymap(), key)?.id === "talk";
  const next = enabled ? key : null;
  if (!desktop || (!force && next === watched)) return;
  watched = next;
  keyRevision++;
  talk.release();
  void send("voice_key", { key: next, anywhere: settings.anywhere }).catch(
    complain,
  );
}
function stopKey() {
  focused.cancel();
  watched = null;
  keyRevision++;
  if (desktop) void send("voice_key", { key: null }).catch(() => {});
}
/** [held, presses] of the key and the controller's button. */
type Keys = { key: [boolean, number]; pad: [boolean, number]; mute: number };
/** When they were last heard from. After half a second a key counts as let go
 * until the next answer. */
let keysAt = -Infinity;
/** Apart from the snapshot, which can wait seconds for a slow drive. */
async function readKeys(mine: VoiceCall) {
  let key = new Presses();
  let version = keyRevision;
  const pad = new Presses();
  let mutes: number | undefined;
  while (call === mine) {
    try {
      const keys = await send<Keys>("voice_key");
      if (call !== mine) return;
      keysAt = performance.now();
      if (version !== keyRevision) {
        version = keyRevision;
        key = new Presses();
      } else if (watched && !picking())
        key.read(
          keys.key,
          () => press("key"),
          () => letGo("key"),
        );
      pad.read(
        keys.pad,
        () => press("pad"),
        () => letGo("pad"),
      );
      // Only the button on the screen may open a microphone.
      if (mutes !== undefined && mutes !== keys.mute && audio?.track)
        void setMuted(!talk.muted);
      mutes = keys.mute;
    } catch {
      /* Asked again. Until then the key counts as let go. */
    }
    await new Promise((done) => setTimeout(done, 30));
  }
}
let aside = false;
export function voiceSnapshot(s: Snapshot) {
  // A controller tool covers Talk and Mute, so press on, press off ends.
  if (aside !== !!s.controller_aside) {
    aside = !aside;
    if (aside) {
      talk.settle();
      audio?.renew();
      refresh();
    }
  }
  if (room !== s.room) {
    if (
      room?.invite !== s.room?.invite ||
      room?.role !== s.room?.role ||
      (seen.size && !voiceRoster(s.room)?.length)
    )
      clearPresence();
    room = s.room;
    call?.sync(room);
  }
  syncAudienceMic(s);
  syncMainOutput(s.audio);
}

function syncAudienceMic(s: Snapshot) {
  // The clock accepted the switch before the speakers reach it. Pause on
  // that first confirmation, and resume only when both boards are clear.
  // During a drop voice chat can stay connected while the board is stale.
  const onAir =
    !!room &&
    room.role !== "solo" &&
    !room.group?.ended &&
    (room.online
      ? s.plan?.mic?.who === room.role || s.view.board.mic?.who === room.role
      : talk.onAir);
  if (onAir !== talk.onAir) {
    talk.setOnAir(onAir);
    if (call || joining) apply();
  }
}

function syncMainOutput({ choice }: Snapshot["audio"]) {
  // Empty while another output opens. That is not a move away from the crowd.
  const next = choice.asio ? "" : choice.main || main;
  if (next !== main) {
    main = next;
    accepted = "";
    const silent = audio?.barred;
    guard();
    if (silent && !audio?.barred) void openOutput();
    refresh();
  }
}
// Suppress the browser's mouse Back action for native Talk as well.
const focused = listenForActivation(
  "talk",
  () => !!call && settings.mode === "push",
  () => {
    if (watched) return;
    press("focused");
    return () => letGo("focused");
  },
);
onPickingChange(() => {
  if (call) {
    talk.release();
    audio?.renew();
    watchKey();
  }
});
window.addEventListener("blur", () => letGo("button"));

// --- Rings ---------------------------------------------------------------

let painter = 0;
let loud = false;
export const tooLoud = "Too loud here for voice activity. Use push to talk.";
/** What stands between you and your friends, in one line. */
export const trouble = () => {
  if (call?.state === "reconnecting") return "Reconnecting voice chat…";
  if (audio?.outputLost) return "Headphones unplugged. Voice is silent.";
  if (audio?.barred)
    return "The crowd would hear your friends there. Voice is silent.";
  if (call && audio?.micMessage) return audio.micMessage;
  if (call && talk.onAir && audio?.track)
    return "Your chat mic is paused while you’re on air.";
  return loud ? tooLoud : notice;
};
const heard = new Map<string, number>();
const rings = (role: string) =>
  document.querySelectorAll<HTMLElement>(
    `[data-voice="${role}"]` +
      (role === room?.role ? ",[data-voice-self]" : ""),
  );
/** Straight to the page ten times a second. The desk never re-renders. */
function paint() {
  if (!call || !room) return;
  const now = performance.now();
  /** `level` in dB of full scale. */
  const speaking = (role: string, on: boolean, level: number, mute = false) => {
    if (on) heard.set(role, now);
    const lit = !mute && now - (heard.get(role) ?? -Infinity) < 250;
    for (const el of rings(role)) {
      el.toggleAttribute("data-speaking", lit);
      el.toggleAttribute("data-muted", mute && !lit);
      if (lit) el.style.setProperty("--loud", ringSize(level).toFixed(2));
    }
  };
  speaking(
    room.role,
    talking(),
    audio?.report.level ?? -100,
    talk.muted || talk.onAir || !audio?.track,
  );
  const noisy = !!audio?.report.loud && settings.mode === "voice";
  if (noisy !== loud) {
    loud = noisy;
    refresh();
  }
  for (const [id, link] of call.links) {
    const peak = link.peer?.level() ?? 0;
    speaking(id, peak > 0.008, 20 * Math.log10(peak + 1e-5), link.muted);
  }
}
function clearRings() {
  heard.clear();
  for (const el of document.querySelectorAll("[data-speaking],[data-muted]")) {
    el.removeAttribute("data-speaking");
    el.removeAttribute("data-muted");
  }
}

/** The headphones the DJ already uses for cueing, if the browser has them. */
export async function cueHeadphones(phones: string) {
  return (await voiceDevices("audiooutput")).find((d) =>
    sameDevice(d.label, phones),
  );
}
