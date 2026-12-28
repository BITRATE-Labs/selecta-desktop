import {
  fxNames,
  type Board,
  type Deck,
  type BeatEffect,
  type Side,
} from "./desk-snapshot.ts";
import {
  beatNames,
  clock,
  db,
  knobs,
  lengths,
  partNames,
} from "./mix-labels.ts";
import { crossGain } from "./silence-rule.ts";

// A phrase locates a pairing. This separate snapshot records what the DJ
// was doing at the click, including a running file behind a closed channel.
export type MixSnapshot = Pick<
  Deck,
  | "fader"
  | "trim"
  | "high"
  | "mid"
  | "low"
  | "assign"
  | "color"
  | "pitch"
  | "lock"
> &
  Pick<Board, "cross" | "master" | "fx"> & {
    side: Side;
    pos: number;
    peak?: number;
    bpm?: number;
    parts: number;
    partEQ?: true;
    shift?: number;
    line?: true;
    beat?: Omit<BeatEffect, "elapsed" | "on">;
    pad?: number;
  };

export function takeMixSnapshot(
  b: Board,
  side: Side,
  bpm: number | undefined,
  peak: number,
  line: boolean,
): MixSnapshot {
  const d = b.decks[side];
  const fx = b.beat_fx;
  const beat =
    fx?.on && (fx.target === side || fx.target === b.decks.length)
      ? {
          effect: fx.effect,
          target: fx.target,
          depth: fx.depth,
          step: fx.step,
          parts: fx.parts,
        }
      : undefined;
  return {
    side,
    pos: d.pos,
    bpm,
    pitch: d.pitch,
    lock: d.lock,
    shift: d.key_shift || undefined,
    fader: d.fader,
    trim: d.trim,
    high: d.high,
    mid: d.mid,
    low: d.low,
    parts: d.parts ?? 7,
    partEQ: d.part_eq || undefined,
    fx: b.fx,
    color: d.color,
    cross: b.cross,
    assign: d.assign,
    master: b.master,
    beat,
    pad: d.pad_fx || undefined,
    // A physical input's meter does not represent the file behind it.
    line: line || undefined,
    peak: line ? undefined : peak,
  };
}

const percentage = (v: number) => Math.round(v * 100) + "%";
const signed = (v: number) => (v > 1 ? "+" + db(v) : db(v).replace("-", "−"));
function equalizer(m: MixSnapshot) {
  const [a, b, c] = m.partEQ ? ["Vocal", "Inst", "Drums"] : ["H", "M", "L"];
  if (m.high === 1 && m.mid === 1 && m.low === 1)
    return m.partEQ ? "Part EQ flat" : "EQ flat";
  return [
    a + " " + signed(m.high),
    b + " " + signed(m.mid),
    c + " " + signed(m.low),
  ].join("   ");
}

function effect(m: MixSnapshot) {
  const name = fxNames[m.fx];
  if (!name || m.fx === "off") return "Color FX off";
  if (!m.color) return name + " centered";
  const action = knobs[m.fx][m.color < 0 ? 0 : 1];
  return name + " · " + action + " " + percentage(Math.abs(m.color));
}

function beatLabel(b: NonNullable<MixSnapshot["beat"]>, side: Side) {
  const fx = beatNames[b.effect];
  if (!fx) return "";
  return [
    b.target === side ? "Deck FX" : "Master FX",
    fx,
    lengths[b.step] + " beat",
    percentage(b.depth),
    b.parts != null && b.parts !== 7 ? partNames(b.parts) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function snapshotHint(m?: MixSnapshot) {
  if (!m || !Number.isFinite(m.pos) || !Number.isInteger(m.side)) return "";
  const route = m.assign === 0 ? "Thru" : m.assign < 0 ? "Left" : "Right";
  const send = m.fader * crossGain(m.cross, m.assign);
  const time = "Deck " + (m.side + 1) + " · " + clock(m.pos, true);
  const tempo = Number.isFinite(m.bpm)
    ? " · " + Number(m.bpm!.toFixed(2)) + " BPM"
    : "";
  const cross =
    m.cross === 0
      ? "Center"
      : (m.cross < 0 ? "L " : "R ") + percentage(Math.abs(m.cross));
  const peak = m.peak != null ? " · Channel peak " + db(m.peak) + "FS" : "";
  return (
    "\n" +
    [
      time + tempo,
      "Fader " + percentage(m.fader) + " · Trim " + signed(m.trim) + peak,
      "Crossfader " +
        cross +
        " · " +
        route +
        " · " +
        percentage(send) +
        " through",
      "Master " + percentage(m.master) + (m.line ? " · External input" : ""),
      "Stems · " + partNames(m.parts),
      equalizer(m),
      effect(m),
      m.beat && beatLabel(m.beat, m.side),
    ]
      .filter(Boolean)
      .join("\n")
  );
}
