import {
  clock,
  HZ,
  type Deck,
  type SamplePad,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { onPad } from "./markers";
import { keyboardNotes, padEffects, type PadBank } from "./music";

type Face = {
  short: string | number;
  hint: string;
  selected: boolean;
  hot?: ReturnType<typeof onPad>;
  assigned?: SamplePad;
};

const sign = (n: number) => (n > 0 ? "+" + n : "−" + Math.abs(n));

function hotCue(song: Song | undefined, n: number, shifted: boolean): Face {
  const hot = onPad(song, n);
  if (!hot)
    return {
      short: shifted ? "·" : "+",
      hint: shifted ? "No cue saved here" : "Set hot cue " + (n + 1) + " here",
      selected: false,
    };
  return {
    hot,
    short: hot.name || clock(hot.at),
    hint:
      (shifted ? "Go to " : "Play from ") +
      (hot.name || "cue") +
      " · " +
      clock(hot.at, true) +
      (shifted ? "" : " · Shift to recall without starting"),
    selected: false,
  };
}

function sample(s: Snapshot, n: number, shifted: boolean): Face {
  const assigned = (s.room?.group?.samples ?? s.samples)?.find(
    (x) => x.index === n,
  );
  const voice = assigned?.name ?? "+";
  const selected = !!((s.view.board.sampler?.mask ?? 0) & (1 << n));
  if (shifted)
    return { assigned, selected, short: "× " + voice, hint: "Stop " + voice };
  const short = assigned?.failed
    ? "Missing"
    : assigned && !assigned.ready
      ? "Loading"
      : voice;
  const hint = assigned
    ? "Play " + voice + " · Shift to stop · Right-click to edit"
    : "Choose a sample for pad " + (n + 1);
  return { assigned, selected, short, hint };
}

function pitchPad(
  d: Pick<Deck, "key_shift" | "key_pad">,
  n: number,
  held: boolean,
  shifted: boolean,
): Face {
  const pitch = keyboardNotes[n];
  const selected = held ? d.key_pad === n + 1 : (d.key_shift ?? 0) === pitch;
  if (!held && shifted)
    return { selected, short: "Root", hint: "Reset key shift" };
  return {
    selected,
    short: pitch ? sign(pitch) : "Root",
    hint:
      (held ? "Hold to play " : "Transpose to ") +
      (pitch ? sign(pitch) + " semitones" : "original key"),
  };
}

function loop(
  d: Pick<Deck, "loop_in" | "loop_out"> & { marks: { bpm: number } },
  beats: number,
  shifted: boolean,
): Face {
  const selected =
    d.loop_out > d.loop_in &&
    Math.abs(d.loop_out - d.loop_in - (beats * 60 * HZ) / d.marks.bpm) < 0.5;
  if (shifted || selected)
    return { selected, short: "Exit", hint: "Exit loop" };
  return {
    selected,
    short: beats < 1 ? "1/" + 1 / beats : beats,
    hint: "Loop " + beats + (beats === 1 ? " beat" : " beats"),
  };
}

function jump(value: number): Face {
  return {
    short: sign(value),
    selected: false,
    hint:
      "Jump " +
      (value < 0 ? "back " : "forward ") +
      Math.abs(value) +
      (Math.abs(value) === 1 ? " beat" : " beats"),
  };
}

function effect(d: Deck, bank: PadBank, index: number, page: number): Face {
  const pad = index + (bank === "fx2" ? 8 : 0);
  return {
    selected: d.pad_fx === index + 1 + page * 8 + (bank === "fx2" ? 16 : 0),
    short: padEffects[pad] + (page ? "×4" : ""),
    hint:
      "Hold for " +
      (pad === 3 ? "Tremolo" : padEffects[pad]) +
      (page ? " · fast" : ""),
  };
}

export type ExtraBank = Extract<PadBank, "jump" | "loop" | "hot" | "key">;
export function shortcutFace(
  bank: ExtraBank,
  d: Pick<Deck, "loop_in" | "loop_out" | "key_shift"> & {
    marks: { bpm: number };
  },
  song: Song | undefined,
  value: number,
  index: number,
  page: number,
  shifted: boolean,
): Face {
  const n = index + page * 8;
  switch (bank) {
    case "hot":
      return hotCue(song, n, shifted);
    case "jump":
      return jump(shifted ? -value : value);
    case "loop":
      return loop(d, 2 ** index / (page ? 16 : 1), shifted);
    case "key":
      return pitchPad(d, n, false, shifted);
  }
}

export function padFace(
  s: Snapshot,
  side: Side,
  song: Song | undefined,
  value: number,
  index: number,
  shifted: boolean,
): Face {
  const d = s.view.board.decks[side],
    bank = s.pads.banks[side],
    page = s.pads.pages[side];
  const n = index + page * 8;
  switch (bank) {
    case "hot":
    case "jump":
    case "loop":
    case "key":
      return shortcutFace(bank, d, song, value, index, page, shifted);
    case "sampler":
      return sample(s, n, shifted);
    case "keyboard":
      return pitchPad(d, n, true, shifted);
    default:
      return effect(d, bank, index, page);
  }
}
