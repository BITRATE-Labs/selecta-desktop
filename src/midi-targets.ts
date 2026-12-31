import controls from "./midi-actions.json";
import { letter } from "./api";
import { padNames } from "./pad-banks";

// Same order as Bank::from_mode in the shared desk.
export const learnBanks = [
  "hot",
  "fx",
  "jump",
  "sampler",
  "keyboard",
  "fx2",
  "loop",
  "key",
] as const;
export const padTarget = (key: string) =>
  /\.(?:padhold|pad|shiftpad)[1-8](?:@[0-7]:[01])?$/.test(key);
export const baseTarget = (key: string) => key.split("@")[0];
export const padSlot = (key: string) =>
  baseTarget(key).replace(".padhold", ".pad");
export const sameSlot = (a: string, b: string) => padSlot(a) === padSlot(b);
export function padScope(key: string) {
  const [base, scope] = key.split("@");
  const [mode = "", page = "0"] = scope?.split(":") ?? [];
  return { base, mode, page };
}
export const targets = [..."abcdefgh", "left", "right"]
  .flatMap((side) =>
    Object.keys(controls.deck)
      .filter((k) => side.length > 1 || side < "e" || k !== "dual")
      .map((k) => side + "." + k),
  )
  .concat(
    (["mix", "visuals"] as const).flatMap((zone) =>
      Object.keys(controls[zone]).map((k) => zone + "." + k),
    ),
  );
export const modeOf = (target: string) => {
  const [zone, name] = baseTarget(target).split(".");
  const list = zone === "mix" || zone === "visuals" ? zone : "deck";
  return (controls[list] as Record<string, string>)[name];
};
/** The shader scenes by the names they have in Visuals. */
const visualNames: Record<string, string> = {
  "hit-black": "Hold for blackout",
  next: "Next visual",
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      "scene-" + (i + 1),
      "Scene " + (i + 1),
    ]),
  ),
  "show-glitch": "Broken signal",
  "show-ink": "Ink",
  "show-lens": "Lens",
  "show-liquid": "Liquid",
  "show-logo": "Broken mirror",
  "show-orrery": "Orrery",
  "show-star": "Collapse",
  "show-terrain": "Edge of now",
  "show-tunnel": "Breakneck",
  "show-undertow": "Undertow",
};
export const midiNames: Record<string, string> = {
  nextleft: "Next deck on left",
  nextright: "Next deck on right",
  ...Object.fromEntries(
    ["left", "right"].flatMap((hand) =>
      Array.from({ length: 8 }, (_, i) => [
        "select" + hand + (i + 1),
        "Select deck " + (i + 1) + " on " + hand,
      ]),
    ),
  ),
  play: "Play / pause",
  nudgeback: "Nudge back",
  nudgeahead: "Nudge ahead",
  pageflip: "Switch pad page",
  routeleft: "Crossfader left",
  routeright: "Crossfader right",
  routethru: "Bypass crossfader",
  center: "Center crossfader",
  swap: "Swap bass",
  wheel: "Jog wheel",
  bend: "Bend",
  touch: "Jog touch",
  scan: "Jog scan",
  beatwheel: "Beat jump wheel",
  shift: "Shift",
  layer: "Layer selected",
  leave: "Layer released",
  elapsed: "Elapsed time",
  remaining: "Remaining time",
  syncmaster: "Tempo source",
  reset: "Lock tempo fader at zero",
  range: "Tempo range",
  keysync: "Key Sync",
  keyreset: "Reset key",
  loopin: "Loop in",
  loopout: "Loop out",
  double: "Double loop",
  half: "Halve loop",
  vinyl: "Vinyl mode",
  input: "Input selector",
  prev: "Previous cue",
  memory: "Save memory cue on nearest beat",
  prevhot: "Previous hot cue",
  nexthot: "Next hot cue",
  markcue: "Set start cue",
  markdrop: "Set drop",
  guidance: "Toggle drop countdown",
  prevpane: "Previous library pane",
  nextpane: "Next library pane",
  next: "Next cue",
  return: "Go to cue",
  start: "Go to start",
  drop: "Go to drop",
  assign: "Crossfader routing",
  layerkey: "Deck selector",
  faderplay: "Fader start",
  fadersync: "Fader sync",
  fadercue: "Fader return",
  drums: "Drums",
  vocal: "Vocal",
  inst: "Instruments",
  parteq: "Part EQ",
  splitdrums: "Move drums to other layer",
  splitvocal: "Move vocal to other layer",
  splitinst: "Move instruments to other layer",
  senddrums: "FX on drums",
  sendvocal: "FX on vocal",
  sendinst: "FX on instruments",
  solodrums: "FX on drums only",
  solovocal: "FX on vocal only",
  soloinst: "FX on instruments only",
  dual: "Dual deck control",
  realign: "Align beats",
  repeatleft: "Hold to jump backward",
  repeatright: "Hold to jump forward",
  booth: "Booth level",
  line: "Line / phono",
  mic: "Microphone switch",
  micbutton: "Audience mic on / off",
  talk: "Voice chat · Talk",
  voicemute: "Voice chat · Mute",
  miclow: "Mic low",
  michigh: "Mic high",
  page: "Pad page",
  browse: "Browse",
  browsepress: "Confirm browser selection",
  browsepush: "Browse folders / confirm load",
  zoom: "Waveform zoom",
  backview: "Back in library",
  view: "Show or hide library",
  fullview: "Expand library",
  beatselect: "Effect selector",
  beattarget: "Beat FX destination",
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      "shiftpad" + (i + 1),
      "Shift + pad " + (i + 1),
    ]),
  ),
  load: "Load highlighted track",
  copydeck: "Copy opposite deck · paused",
  left4: "Jump back four beats",
  right4: "Jump forward four beats",
  left16: "Jump back 16 beats",
  right16: "Jump forward 16 beats",
  four: "Loop four beats",
  eight: "Loop eight beats",
  needle: "Seek on waveform",
  slip: "Slip",
  reverse: "Slip Reverse",
  quantize: "Quantize transport",
  bankfx: "Pad FX 1",
  bankfx2: "Pad FX 2",
  bankkey: "Key shift",
  bankkeyboard: "Keyboard",
  banksampler: "Sampler",
  samplelevel: "Sampler volume",
  samplecue: "Sampler headphone cue",
  beattoggle: "Beat FX on / off",
  beatplus: "Beat FX longer",
  beatminus: "Beat FX shorter",
  beatdepth: "Beat FX depth",
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      "padhold" + (i + 1),
      "Pad " + (i + 1) + " · current mode",
    ]),
  ),
  hold: "Hold Cue",
  cue: "Headphone cue",
  sync: "Sync",
  lock: "Key lock",
  loop: "Loop four bars",
  back: "Jump back eight bars",
  ahead: "Jump ahead eight bars",
  bankjump: "Beat jump bank",
  bankhot: "Hot cue bank",
  bankloop: "Loop bank",
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      "pad" + (i + 1),
      "Pad " + (i + 1) + " · current bank",
    ]),
  ),
  pitch: "Tempo fader",
  trim: "Trim",
  low: "Low EQ",
  mid: "Mid EQ",
  high: "High EQ",
  color: "Color knob",
  fxfilter: "Color FX · Filter",
  fxspace: "Color FX · Space",
  fxdub: "Color FX · Dub Echo",
  fxcrush: "Color FX · Crush",
  fxpitch: "Color FX · Pitch",
  fxnoise: "Color FX · Noise",
  fxoff: "Color FX · Off",
  fader: "Channel fader",
  cross: "Crossfader",
  master: "Master level",
  mastercue: "Master Cue",
  blend: "Headphone blend",
  phones: "Headphone level",
};
export function zoneName(zone: string) {
  if (zone === "left") return "Left side";
  if (zone === "right") return "Right side";
  if (zone === "mix") return "Mixer";
  if (zone === "visuals") return "Visuals";
  return zone ? "Deck " + letter("abcdefgh".indexOf(zone)) : "All";
}
export function bindingName(key: string) {
  const { base, mode, page } = padScope(key);
  const [deck, control] = base.split(".");
  if (mode && padTarget(key)) {
    const name = (midiNames[control] ?? control).split(" · ")[0];
    return [
      zoneName(deck),
      name,
      padNames[learnBanks[Number(mode)]],
      "Page " + (Number(page) + 1),
    ].join(" · ");
  }
  const names = deck === "visuals" ? visualNames : midiNames;
  return zoneName(deck) + " · " + (names[control] ?? control);
}
