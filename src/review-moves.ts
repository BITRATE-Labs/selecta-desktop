import {
  type Event,
  type Review,
  effects,
  fxNames,
  letter,
  roleName,
  sides,
} from "./api";
import { fxDestination } from "./deck-coverage";
import {
  beatNames,
  lengths,
  partNames,
  recordingClock as clock,
} from "./mix-labels";
import { padEffects, keyboardNotes } from "./music";

const partGain = (op: string) =>
  op === "high"
    ? "Vocal"
    : op === "mid"
      ? "Inst"
      : op === "low"
        ? "Drums"
        : null;
const partMove = (e: Event) =>
  !!e.change.partner ||
  ["parts", "part_eq", "fx_parts"].includes(e.change.op) ||
  !!(e.partEq && partGain(e.change.op));
export const bassMove = (e: Event) => e.change.op === "low" && !e.partEq;
const performanceOps = new Set([
  "beat_on",
  "beat_select",
  "beat_target",
  "beat_time",
  "beat_depth",
  "select_fx",
  "color",
  "sample",
  "sample_level",
  "pad_fx",
  "keyboard",
  "transpose",
  "beat_jump",
  "loop",
  "cue_loop",
  "resize_loop",
]);

export function matchingMoves(events: Event[], filter: string, bass: Event[]) {
  if (filter === "all") return events;
  if (filter === "low") return bass;
  return events.filter(
    (e) =>
      e.change.op === filter ||
      (filter === "layers" && partMove(e)) ||
      (filter === "performance" &&
        (performanceOps.has(e.change.op) || partMove(e))),
  );
}

function sampleMove({ value, cut }: Event["change"]) {
  if (cut)
    return (
      "Play pad " +
      value +
      " · " +
      clock(cut.start, true) +
      " to " +
      clock(cut.end, true)
    );
  const slot = Math.abs(value) - 1;
  if (slot < 0) return "Stop samples";
  return value > 0
    ? "Pad " + (slot + 1) + " · No sample"
    : "Stop pad " + (slot + 1);
}

function mixerMove(change: Event["change"], prefix: string) {
  const { op, value } = change;
  switch (op) {
    case "fx_parts":
      return prefix + "Deck FX · " + partNames(value);
    case "beat_on":
      return prefix + "Beat FX " + (value ? "on" : "off");
    case "beat_select":
      return prefix + "Beat FX · " + beatNames[value];
    case "beat_target":
      return prefix + "Beat FX → " + fxDestination(value, sides.length);
    case "beat_time":
      return prefix + "Beat FX · " + lengths[value] + " beat";
    case "beat_depth":
      return prefix + "Beat FX depth " + value.toFixed(2);
    case "sample_level":
      return prefix + "Sampler level " + value.toFixed(2);
    case "sample":
      return prefix + sampleMove(change);
    case "select_fx":
      return prefix + "Color FX · " + fxNames[effects[value]];
  }
}

function layerMove(change: Event["change"], deck: string) {
  const { op, value, side } = change;
  switch (op) {
    case "parts":
      return deck + "parts · " + partNames(value);
    case "part_eq":
      return deck + (value ? "Part EQ" : "Band EQ");
    case "split":
      return (
        deck +
        "moved " +
        partNames(value) +
        " → " +
        letter(change.destination ?? side ^ 2)
      );
    case "copy_deck":
      return (
        deck +
        "copied → " +
        letter(change.destination ?? side ^ 1) +
        " · paused"
      );
  }
}

const signed = (n: number) => (n > 0 ? "+" : "") + n;

function padMove({ op, value }: Event["change"], deck: string) {
  const slot = Math.abs(value) - 1;
  const action = value > 0 ? "" : "release ";
  switch (op) {
    case "pad_fx":
      return (
        deck +
        (slot < 0
          ? "end pad FX"
          : action +
            padEffects[Math.floor(slot / 16) * 8 + (slot % 8)] +
            (slot & 8 ? " ×4" : ""))
      );
    case "transpose":
      return deck + "key " + signed(value);
    case "keyboard":
      return (
        deck +
        (slot < 0
          ? "end keyboard"
          : action + "key " + signed(keyboardNotes[slot]))
      );
    case "wheel":
      return deck + "jog " + signed(Math.round(value / 48)) + " ms";
  }
}

function controlMove(
  { op: k, value }: Event["change"],
  prefix: string,
  deck: string,
) {
  switch (k) {
    case "slip":
    case "reverse":
    case "touch":
    case "lock":
      return deck + k + " " + (value ? "on" : "off");
  }
  return (
    (["cross", "master", "resume"].includes(k) ? prefix : deck) +
    (k === "beat_jump"
      ? "jump " + signed(value) + " beats"
      : k === "cue_loop"
        ? "saved loop"
        : k.replaceAll("_", " ")) +
    ([
      "fader",
      "color",
      "low",
      "mid",
      "high",
      "pitch",
      "master",
      "cross",
      "trim",
    ].includes(k)
      ? " " + value.toFixed(2)
      : "")
  );
}

export function describeMove(
  e: Event,
  notes: Review["notes"],
  partEq = e.partEq,
) {
  const { op: k, value, side } = e.change;
  const prefix = roleName(e.who, notes) + " · ";
  const mixer = mixerMove(e.change, prefix);
  if (mixer) return mixer;
  const paired = e.change.partner && !["split", "copy_deck"].includes(k);
  const deck =
    prefix +
    (paired ? letter(side & ~2) + " + " + letter(side | 2) : letter(side)) +
    " ";
  const gain = partEq && partGain(k);
  if (gain) return deck + gain + " level " + value.toFixed(2);
  return (
    layerMove(e.change, deck) ??
    padMove(e.change, deck) ??
    controlMove(e.change, prefix, deck)
  );
}
