import type { Library, Song, Side } from "./api";

export type PadBank =
  "jump" | "hot" | "loop" | "fx" | "fx2" | "keyboard" | "key" | "sampler";
export const hits = [
  "Kick",
  "Rim",
  "Snare",
  "Clap",
  "Hat",
  "Open",
  "Tom",
  "Crash",
  "Sub",
  "Chord",
  "Bell",
  "Clav",
  "Glass",
  "Zip",
  "Rise",
  "Fall",
];
export const padEffects = [
  "Gate",
  "Duck",
  "Chop",
  "Trem",
  "Pan",
  "Switch",
  "Spark",
  "Drive",
  "Half",
  "Rise",
  "Fall",
  "Pulse",
  "Spin",
  "Side",
  "Ring",
  "Fold",
];
export const keyboardNotes = [
  -4, -3, -2, -1, 0, 1, 2, 3, -12, -9, -7, -5, 4, 5, 7, 12,
];
export const alternateJumps = [-2, 2, -8, 8, -32, 32, -128, 128];
export const standardJumps = [-1, 1, -4, 4, -16, 16, -64, 64];
export type Cue = {
  origin?: string;
  key: string;
  name: string;
  at: number;
  end?: number | null;
  slot?: number | null;
  kind: string;
  /** The look an imported cue arrived with. The DJ's own choice wins. */
  art?: import("./cue-art").CueArt;
};
export type SourceFolder = {
  key: string;
  name: string;
  depth: number;
  at: number;
};
export type Playlist = {
  originIds?: string[];
  overlay?: import("./playlist-additions").Overlay;
  key: string;
  name: string;
  folder: string[];
  ids: string[];
  // Beatport lists read from Rekordbox's cache: where they came from, and
  // why rows may be missing.
  note?: string;
  warning?: string;
};
export function playlistName(
  lists: readonly Pick<Playlist, "name">[] = [],
  now = new Date(),
) {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  const stamp = local.toISOString().slice(0, 19);
  const names = new Set(lists.map((l) => l.name.toLowerCase()));
  let name = stamp;
  for (let n = 2; names.has(name.toLowerCase()); n++)
    name = stamp + " (" + n + ")";
  return name;
}

export type Fields = Record<string, string>;
export type Imported = {
  fields: Fields;
  cues: Cue[];
  tempos: Fields[];
  markers: Fields[];
  issue: string;
};
export type Notes = {
  phrase_anchor?: number | null;
  primary_drop?: number | null;
  phrases?: import("./api").PhraseOverride[];
  styles?: Record<string, import("./cue-art").CueArt>;
  manual: boolean;
  pinned: string[];
  cues: Cue[];
  hidden: string[];
};
export type LinkedLibrary = {
  native?: boolean;
  file: string;
  stamp: string;
  items: Record<string, Imported>;
  lists: Playlist[];
  outline?: SourceFolder[];
  missing: number;
  skipped_refs: number;
};
export const providerNames = {
  serato: "Serato",
  virtualdj: "VirtualDJ",
  traktor: "Traktor Pro",
  engine: "Engine DJ",
  usb: "Rekordbox USB",
  mixxx: "Mixxx",
  djay: "djay Pro",
  itunes: "Apple Music / iTunes",
  musicbee: "MusicBee",
  mediamonkey: "MediaMonkey",
} as const;
export type Provider = keyof typeof providerNames;
export const providers = Object.keys(providerNames) as Provider[];
export function links(catalog: Catalog | undefined) {
  const out: { key: "xml" | Provider; link: LinkedLibrary }[] = [];
  if (catalog?.linked) out.push({ key: "xml", link: catalog.linked });
  for (const key of providers) {
    const source = catalog?.collections?.[key];
    if (source) out.push({ key, link: source.link });
  }
  return out;
}
export type Catalog = {
  additions?: import("./playlist-additions").Additions[];
  beatport?: import("./beatport").Shelf;
  playlist_references?: Record<
    string,
    { title?: string; artist?: string; key?: string; bpm?: string }
  >;
  private_lists?: string[];
  selecta_links?: Record<string, unknown>;
  private_tracks?: string[];
  /** Later versions of private files, and linked rows that hold one. */
  private_from?: Record<string, string>;
  previews_off?: boolean;
  source_paused?: boolean;
  native_ids?: Record<string, { id: string; stamp: string }>;
  linked?: LinkedLibrary | null;
  collections?: Partial<
    Record<
      Provider,
      {
        link: LinkedLibrary;
        ids: Record<string, { id: string; stamp: string }>;
        volume?: string | null;
      }
    >
  >;
  local: Record<string, Notes>;
  playlists: Playlist[];
  jumps: number[];
  jumps2?: number[];
};
export type Progress = {
  provider?: Provider;
  active: boolean;
  folder: boolean;
  completed: number;
  total: number;
  cancel: boolean;
};
export function hotCue(track: Song | undefined, slot: number) {
  return (
    track?.mine?.cues.find((c) => c.slot === slot) ??
    track?.source?.cues.find(
      (c) => c.slot === slot && !track.mine?.hidden.includes(c.key),
    )
  );
}

export function decorate(lib: Library): Library {
  const sources = links(lib.catalog);
  const raw: Record<string, Imported> = {};
  for (const { key, link } of sources) {
    for (const [id, item] of Object.entries(link.items)) {
      const earlier = raw[id];
      const cues = item.cues.map((c) => ({
        ...c,
        origin: key === "xml" ? "Rekordbox" : providerNames[key],
      }));
      raw[id] = earlier
        ? { ...earlier, cues: [...earlier.cues, ...cues] }
        : { ...item, cues };
    }
  }
  const songs: Song[] = [...lib.songs];
  // References are playlist rows only. Never turn one into a local audio ID.
  const displayed = new Set(songs.map((s) => s.id));
  const labels = lib.catalog?.playlist_references;
  for (const list of lib.catalog?.playlists ?? []) {
    for (const id of list.ids) {
      if (displayed.has(id)) continue;
      const label = labels?.[id];
      if (!id.startsWith("ref:")) {
        if (label && /^[0-9a-f]{64}$/.test(id)) {
          displayed.add(id);
          songs.push({
            id,
            path: "",
            title: label.title || "Missing recording",
            artist: label.artist || "",
            key: label.key || "",
            tagged: !!Number(label.bpm),
            marks: { bpm: Number(label.bpm) || 120, grid: 0, cue: 0, drop: 0 },
            unavailable:
              "Add this recording to your music folders or import a package with audio.",
          });
        }
        continue;
      }
      const match = /^ref:(beatport|soundcloud):([1-9]\d{0,18})$/.exec(id);
      if (!match) continue;
      displayed.add(id);
      const [, service, number] = match;
      const provider = service === "beatport" ? "Beatport" : "SoundCloud";
      songs.push({
        id,
        path: "",
        title: label?.title || provider + " #" + number,
        artist: label?.artist || provider,
        key: label?.key || "",
        tagged: !!Number(label?.bpm),
        marks: { bpm: Number(label?.bpm) || 120, grid: 0, cue: 0, drop: 0 },
        meta:
          service === "beatport"
            ? { BeatportID: number }
            : { SoundCloudID: number },
        unavailable: provider + " link · No local audio",
      });
    }
  }
  const locked = new Set(lib.catalog?.private_lists);
  const privateMarks = new Set(lib.catalog?.private_tracks);
  // Covered by an earlier version, or kept from its private playlist.
  const covered = new Set(Object.keys(lib.catalog?.private_from ?? {}));
  const privateFromList = new Set(
    [
      ...(lib.catalog?.playlists ?? []),
      ...sources.flatMap(({ link }) => link.lists),
    ]
      .filter((l) => locked.has(l.key))
      .flatMap((l) => l.ids),
  );
  for (const list of lib.catalog?.additions ?? []) {
    if (locked.has(list.key))
      for (const row of list.rows) privateFromList.add(row.id);
  }
  for (const [id, imported] of Object.entries(raw)) {
    if (!imported.issue) continue;
    const fields = imported.fields;
    songs.push({
      id,
      path: fields.Location ?? "",
      title: fields.Name || "Unavailable track",
      artist: fields.Artist ?? "",
      key: fields.Tonality ?? "",
      tagged: !!Number(fields.AverageBpm),
      marks: {
        bpm: Number(fields.AverageBpm) || 120,
        grid: 0,
        cue: 0,
        drop: 0,
      },
      unavailable: imported.issue,
    });
  }
  return {
    ...lib,
    songs: songs.map((s) => {
      const source = raw[s.id],
        meta = { ...s.meta, ...source?.fields };
      return {
        ...s,
        privateTrack:
          privateMarks.has(s.id) ||
          (covered.has(s.id) && !privateFromList.has(s.id)),
        privateList: privateFromList.has(s.id),
        meta,
        mine: lib.catalog?.local[s.id],
        source,
        localPlays: lib.totals?.[s.id] ?? 0,
        sourcePlays: Math.max(0, Number(meta.PlayCount) || 0),
      };
    }),
  };
}
export function reconcilePlays(lib: Library, recent: [string, number][]) {
  const map = new Map(recent);
  if (!recent.some(([key, n]) => n > (lib.totals?.[key] ?? 0))) return lib;
  return {
    ...lib,
    totals: { ...lib.totals, ...Object.fromEntries(recent) },
    songs: lib.songs.map((s) =>
      map.has(s.id) ? { ...s, localPlays: map.get(s.id) } : s,
    ),
  };
}
export const djPlays = (s: Song) => (s.localPlays ?? 0) + (s.sourcePlays ?? 0);

// Pitch classes are indexed from C. The lookup represents music theory data only.
const wheelMinor = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
const wheelMajor = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const minor = [
  "Cm",
  "C♯m",
  "Dm",
  "E♭m",
  "Em",
  "Fm",
  "F♯m",
  "Gm",
  "G♯m",
  "Am",
  "B♭m",
  "Bm",
];
const major = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
// Each pair shares a tonic. A single key (including the master shortcut)
// remains an exact match, even when the library uses standard notation.
export const keyPairs = wheelMinor
  .map((number, pitch) => ({
    number,
    pair: number + "A/" + wheelMajor[pitch] + "B",
  }))
  .sort((a, b) => a.number - b.number)
  .map((x) => x.pair);
export function filterKeys(key: string) {
  return key
    ? (keyPairs.includes(key) ? key.split("/") : [key]).map((k) =>
        displayKey(k).toLowerCase(),
      )
    : null;
}
export function displayKey(raw: string, camelot = true, shift = 0) {
  const text = raw.trim();
  const value = text
    .replace(/\s+/g, "")
    .replaceAll("♭", "b")
    .replaceAll("♯", "#")
    // Open Key, as other DJ software tags it. 1m is A minor, or 8A.
    .replace(
      /^0?([1-9]|1[0-2])([md])$/,
      (_, n, mode) => ((+n + 6) % 12) + 1 + (mode === "m" ? "A" : "B"),
    );
  const wheel = value.match(/^0?([1-9]|1[0-2])([aAbB])$/);
  let pitch, isMinor;
  if (wheel) {
    isMinor = wheel[2].toUpperCase() === "A";
    pitch = (isMinor ? wheelMinor : wheelMajor).indexOf(+wheel[1]);
  } else {
    const note = value.match(
      /^([A-Ga-g])([#b]?)(m|M|min|maj|minor|major|Min|Maj|Minor|Major|MIN|MAJ)?$/,
    );
    if (!note) return text;
    isMinor = note[3] !== "M" && /^(m|min|minor)$/i.test(note[3] || "");
    const natural = [9, 11, 0, 2, 4, 5, 7][
      note[1].toUpperCase().charCodeAt(0) - 65
    ];
    pitch =
      (natural + (note[2] === "#" ? 1 : note[2] === "b" ? -1 : 0) + 12) % 12;
  }
  pitch = (pitch + (shift % 12) + 12) % 12;
  return camelot
    ? String((isMinor ? wheelMinor : wheelMajor)[pitch]) + (isMinor ? "A" : "B")
    : (isMinor ? minor : major)[pitch];
}
/** Interpret the displayed key, including the live semitone shift. Unknown
 * metadata is left alone instead of guessing a key or a mode. */
export function keyHint(
  raw: string,
  camelot = /^0?(?:[1-9]|1[0-2])[AB]$/i.test(raw.replace(/\s+/g, "")),
  shift = 0,
) {
  const wheel = displayKey(raw, true, shift);
  if (!/^(?:[1-9]|1[0-2])[AB]$/.test(wheel)) return {};
  const note = displayKey(wheel, false);
  const label = note.endsWith("m")
    ? note.slice(0, -1) + " minor"
    : note + " major";
  return {
    "data-key-hint": true,
    "data-hint": camelot ? label : wheel + " · Camelot",
    "aria-description": camelot ? label : "Camelot " + wheel,
  };
}
export function tempo(value: number) {
  return String(Number(value.toFixed(2)));
}
export function beatsText(bars: number) {
  const ticks = Math.ceil(Math.max(0, Math.abs(bars) * 4 - 0.0001));
  const whole = Math.floor(ticks / 4),
    remaining = ticks % 4;
  return [
    whole ? whole + (whole === 1 ? " bar" : " bars") : "",
    remaining || !whole
      ? remaining + (remaining === 1 ? " beat" : " beats")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function phaseAt(pos: number, grid: number, bpm: number) {
  const ticks = Math.floor(((pos - grid + 0.51) * bpm) / (48000 * 60));
  return {
    bar: Math.floor(ticks / 4) + 1,
    beat: ((((ticks % 4) + 4) % 4) + 1) as number,
  };
}
export function padPayload(
  i: Side,
  d: { id: string; rev: number },
  bank: PadBank,
  slot: number,
  page = 0,
) {
  return {
    side: i,
    id: d.id,
    rev: d.rev,
    bank,
    slot,
    ...(page ? { page } : {}),
  };
}
