const transports = ["traditional", "wide", "minimal", "snap"] as const;
export type Transport = (typeof transports)[number];
export function transportValid(value: unknown): value is Transport {
  return transports.some((t) => t === value);
}
export function transportDefault(preset: string): Transport {
  return preset === "keyboard" ? "wide" : "traditional";
}

// Only fixed control names enter local storage, never rendered text or arbitrary IDs.
const labels: Record<string, string> = {
  play: "Play / Pause",
  hold: "Hold Cue",
  cue: "Headphone cue",
  fader: "Volume fader",
  trim: "Trim",
  high: "High EQ",
  low: "Low EQ",
  mid: "Mid EQ",
  color: "Color FX",
  tempo: "Tempo",
  range: "Tempo range",
  sync: "Sync",
  syncmaster: "Tempo master",
  lock: "Key lock",
  quantize: "Quantize",
  reset: "Tempo reset",
  loop: "Loop",
  back: "Jump back",
  ahead: "Jump ahead",
  load: "Load",
  master: "Master level",
  phones: "Headphone level",
  cross: "Crossfader",
  blend: "Cue balance",
  mastercue: "Master cue",
  pad: "Performance pad",
  bank: "Pad mode",
  pageflip: "Pad page",
  vocal: "Vocals",
  drums: "Drums",
  inst: "Instruments",
  "smart-snap": "Smart Snap",
  align: "Align",
  filters: "Filters",
  "clear-filters": "Clear filters",
  "toggle-playlists": "Playlists",
  panes: "Library split",
  room: "Room",
  record: "Record",
  takes: "Recordings",
  audio: "Audio",
  viewPrefs: "Layout",
  "display-preset": "Display preset",
  "live-load": "Live Load",
  "mark-mix": "Mark Mix",
  link: "Link marks",
  "reactions-menu": "Reactions",
  "zoom-in": "Zoom in",
  "zoom-out": "Zoom out",
  "speaker-level": "Speaker volume",
  "speaker-mute": "Speaker mute",
  "audio-settings": "Audio settings",
  eject: "Eject",
  clone: "Clone",
  wave: "Stacked waveform",
  overview: "Overview waveform",
  detail: "Detail waveform",
  track: "Track row",
  playlist: "Playlist",
  button: "Other buttons",
  slider: "Other sliders",
  select: "Other selectors",
  checkbox: "Other switches",
};
export function targetName(midi?: string, id?: string) {
  const key = midi
    ?.replace(/^(?:[a-h]|mix|undefined)\./, "")
    .replace(/^bank.+/, "bank")
    .replace(/^padhold\d+$/, "pad");
  for (const k of [key, id?.replace(/-?\d+$/, "")])
    if (k && Object.hasOwn(labels, k)) return labels[k];
}
export type Stat = {
  count: number;
  area: number;
  repeats: number;
  misses: number;
};
export type Counts = Record<string, Stat>;
export function countPress(
  row: Stat | undefined,
  area: number,
  repeat: boolean,
  near: boolean,
): Stat {
  return {
    count: (row?.count ?? 0) + 1,
    area: (row?.area ?? 0) + Math.max(1, Math.round(area)),
    repeats: (row?.repeats ?? 0) + Number(repeat),
    misses: (row?.misses ?? 0) + Number(near),
  };
}
export function density(row: Stat) {
  return (row.count * row.count * 1000) / row.area;
}
export function readCounts(raw: string): Counts {
  const result: Counts = {};
  try {
    for (const [key, row] of Object.entries(JSON.parse(raw) as Counts)) {
      const [view, label, ...tail] = key.split("|");
      if (
        tail.length ||
        !Object.values(labels).includes(label) ||
        !/^(keyboard|controller|practice|review)\.(mix|stack|browse)\.(minimal|wide|traditional|snap)$/.test(
          view,
        )
      )
        continue;
      if (
        row &&
        [row.count, row.area, row.misses, row.repeats].every(
          (x) => Number.isSafeInteger(x) && x >= 0,
        ) &&
        row.area &&
        row.count
      )
        result[key] = row;
    }
  } catch {
    return {};
  }
  return result;
}

export const cols = 80,
  rows = 48;
export function gridCell(x: number, y: number, width: number, height: number) {
  const cell = (n: number, size: number, count: number) =>
    Math.min(
      count - 1,
      Math.max(0, Math.floor((n * count) / Math.max(1, size))),
    );
  return cell(x, width, cols) + cols * cell(y, height, rows);
}
export type Point = { x: number; y: number; at: number };
export function nearMiss(
  p: Point | undefined,
  b: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  now: number,
) {
  if (!p || now - p.at > 750) return false;
  const gap = Math.hypot(
    Math.max(0, b.left - p.x, p.x - b.right),
    Math.max(0, b.top - p.y, p.y - b.bottom),
  );
  return gap > 0 && gap <= 8;
}
