import type { DeckSettings, Song } from "./api";
import type { Cue, Imported } from "./music";
import type { CueArt } from "./cue-art";

export type Marker = Cue & {
  imported: boolean;
  memory: boolean;
  off?: "hidden" | "covered";
  sourceAt?: number;
  /** A second imported cue shown at the same line in the editor. */
  with?: string;
  look?: CueArt;
  note?: string;
  hover?: boolean;
};

type Track = Pick<Song, "mine" | "notes"> & {
  source?: Pick<Imported, "cues" | "memoryBeats">;
};

/** Stored playback cues only. Places never enter this list. */
export function isMemory(c: Cue) {
  return c.slot == null || !!c.memory;
}

export function plainMemory(c: Cue) {
  return (
    c.slot == null && c.end == null && c.kind !== "loop" && c.kind !== "load"
  );
}

// Match the desk's visible(): preserve the source order, including two
// imports on the same pad. Only a local key or pad covers an import.
function read({ mine, source }: Track, all: boolean) {
  const local = mine?.cues ?? [];
  const keys = new Set(local.map((c) => c.key));
  const slots = new Set(local.map((c) => c.slot));
  const hidden = new Set(mine?.hidden);
  const result: Marker[] = [];
  function add(c: Cue, imported: boolean, off?: Marker["off"]) {
    if (off && !all) return;
    const beat =
      imported && !off && plainMemory(c)
        ? source?.memoryBeats?.get(c.at)
        : undefined;
    result.push({
      ...c,
      ...(beat != null && { at: beat, sourceAt: c.at }),
      imported,
      off,
      memory: isMemory(c),
      look: mine?.styles?.[c.key] ?? c.art,
    });
  }
  for (const c of source?.cues ?? []) {
    const covered = keys.has(c.key) || (c.slot != null && slots.has(c.slot));
    add(
      c,
      true,
      hidden.has(c.key) ? "hidden" : covered ? "covered" : undefined,
    );
  }
  for (const c of local) add(c, false);
  return result;
}

// A decorated song is replaced on change. Never sort its cached cues in place.
const cache = new WeakMap<Track, Marker[]>();
export function cues(song?: Track): readonly Marker[] {
  if (!song) return [];
  let saved = cache.get(song);
  if (!saved) {
    saved = read(song, false);
    cache.set(song, saved);
  }
  return saved;
}

/** The memory cues and loops the deck can call, in the order they play. */
export function memoryCues(song: Track | undefined, length: number) {
  return cues(song)
    .filter((c) => c.memory && c.at < length)
    .sort((a, b) => a.at - b.at);
}

/** Rooms and the two waveform views put the DJ's own cues first. */
export function ownFirst(song: Track) {
  return cues(song).toSorted((a, b) => Number(a.imported) - Number(b.imported));
}

export function onPad(song: Track | undefined, slot: number) {
  return cues(song).find((c) => c.slot === slot);
}

export function stopNames(s: DeckSettings) {
  return [
    (s.stop_memory ?? true) && "Memory cues",
    (s.stop_hot ?? true) && "Hot cues",
    (s.stop_loops ?? true) && "Loops",
    (s.stop_sections ?? true) && "Section starts",
    (s.stop_phrases ?? true) && "Phrases and bass hits",
    (s.stop_notes ?? true) && "Notes",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function label(m: Marker) {
  if (m.name) return m.name;
  if (m.slot != null) return "Pad " + (m.slot + 1);
  if (!m.memory) return "Note";
  return m.end == null ? "Memory cue" : "Loop";
}

const padInks = [
  "mint",
  "red",
  "sky",
  "gold",
  "violet",
  "orange",
  "pink",
  "#b6eb58",
] as const;
export function look(
  m: Pick<Marker, "look" | "memory" | "slot" | "end">,
): CueArt {
  if (m.look) return m.look;
  if (!m.memory && m.slot == null) return { ink: "light", icon: "note" };
  return {
    ink: m.slot == null ? "red" : padInks[m.slot % padInks.length],
    icon: m.end == null ? "mark" : "loop",
  };
}

/** A marker with a text on its flag is bold until the DJ says otherwise. */
export function usualWeight({ name, note, hover }: Marker) {
  return (name || note) && !hover ? "bold" : "thin";
}

function withNotes(song: Track) {
  const all = read(song, true);
  const { places = [], on = {} } = song.notes ?? {};
  const keys = new Set(all.map((m) => m.key));
  function place(c: Cue, imported: boolean) {
    keys.add(c.key);
    const chosen = imported ? song.mine?.styles?.[c.key] : undefined;
    all.push({
      ...c,
      slot: null,
      memory: false,
      imported,
      look: chosen ?? c.art,
    });
  }
  for (const c of places) place(c, false);
  // A missing source must not cost a note, or create a playable cue.
  for (const [key, note] of Object.entries(on))
    if (note.cue && !keys.has(key)) place({ ...note.cue, key }, true);
  for (const m of all) {
    m.note = on[m.key]?.text;
    m.hover = on[m.key]?.hover;
  }
  return all;
}

function pairMemory(m: Marker, other: Marker) {
  m.with = other.key;
  m.memory = true;
  m.name ||= other.name;
  m.end ??= other.end;
  // A color that only came with the memory cue must not repaint the pad.
  if (other.look !== other.art) m.look ??= other.look;
  m.hover ||= other.hover;
  if (other.note && other.note !== m.note)
    m.note = m.note ? m.note + "\n" + other.note : other.note;
}

/** The editor and note layer see the whole list, including hidden cues.
 * Pair imported pins only for display. A pad press still sees the original. */
export function markers(song?: Track): Marker[] {
  if (!song) return [];
  const all = withNotes(song);
  const pairs = new Map<string, Marker[]>();
  const group = (m: Marker) => JSON.stringify([m.at, m.origin, m.off]);
  for (const m of all) {
    if (m.imported && m.slot == null && m.memory) {
      const key = group(m);
      const row = pairs.get(key) ?? [];
      row.push(m);
      pairs.set(key, row);
    }
  }
  const joined = new Set<Marker>();
  for (const m of all) {
    if (!m.imported || m.slot == null || m.memory) continue;
    const other = pairs.get(group(m))?.shift();
    if (!other) continue;
    joined.add(other);
    pairMemory(m, other);
  }
  return all.filter((m) => !joined.has(m)).sort((a, b) => a.at - b.at);
}
