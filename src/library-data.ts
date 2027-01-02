import type { Catalog, Edits, Fields, Notes, Imported } from "./music";

export type Marks = {
  bpm: number;
  grid: number;
  cue: number;
  drop: number;
};
export type PhraseMarker = {
  at: number;
  kind: "phrase" | "intro" | "drop" | "break" | "hype" | "outro" | "build";
  bass_at?: number;
  origin: "estimated" | "detected" | "imported" | "manual";
};
export type PhraseAnchor = { at: number; kind?: PhraseMarker["kind"] };
export type PhraseOverride = {
  original?: PhraseAnchor;
  replacement?: PhraseMarker;
};

export type Analysis = Pick<Marks, "bpm" | "grid"> & {
  mp3_grid_shift_ms?: number;
  recommended: boolean;
  phrases: PhraseMarker[];
};
export type Song = {
  /** Explicit personal tags, plus the broader styles used for searching. */
  tags?: import("./track-tags").TrackTag[];
  tagGroups?: import("./track-tags").TrackTag[];
  /** Shown only in All tracks. Each copy retains its own ID and edits. */
  copyCount?: number;
  /** An occurrence in a playlist shared by a room DJ. */
  room_row?: string;
  roomContribution?: boolean;
  /** A guest supplies this entry. Empty when the guest is away. */
  supplier?: import("./desk-snapshot").Role | "";
  roomGrid?: import("./room-cues").GridOrigin;
  linked_cues?: import("./linked-cues").LinkedCues;
  energy?: number;
  beatport?: import("./beatport").Recording;
  /** Catalogue suggestions only. Never an import, playback binding or purchase. */
  beatportListings?: import("./beatport-listings").Listing[];
  analysis?: Analysis | null;
  phrases?: PhraseMarker[];
  primary_drop?: number | null;
  phrase_review?: PhraseAnchor[];
  damaged_seconds?: number | null;
  phraseReadOnly?: boolean;
  onGrid?: boolean;
  has_grid?: boolean;
  id: string;
  title: string;
  artist: string;
  key: string;
  marks: Marks;
  tagged: boolean;
  path: string;
  meta?: Fields;
  source?: Imported;
  mine?: Edits;
  notes?: Notes;
  /** This occurrence in a playlist, retained through filters and sorting. */
  listRow?: import("./library-notes").ListRow;
  /** Session-local attribution, which can differ for two plays of one file. */
  historyDJ?: string;
  /** This row stands for one side of a favorite mix. */
  mixRow?: { mix: import("./mix-marks").Group; note: string };
  unavailable?: string;
  /** Library display only. The two counters below always belong to this copy. */
  recordingId?: string;
  recordingPlays?: number;
  localPlays?: number;
  sourcePlays?: number;
  /** Where the list says it is from. */
  from?: import("./source-sections").Source;
  privateTrack?: boolean;
  lockReason?: string;
  inheritedLock?: boolean;
  privateList?: boolean;
  vaulted?: boolean;
  /** An exact edit available for download from the signed-in Vault. */
  vaultEntry?: string;
  vaultShareable?: boolean;
  /** Somebody shared this one track with the signed-in member. */
  vaultShare?: string;
  /** A playback offer only. Never a file to upload, save, or send to a room. */
  friendPlay?: import("./friend-vault").Borrowed;
  /** A friend may have this track. `unavailable` says what went wrong. */
  friendIssue?: boolean;
  /** The matching item in the signed-in member's Selecta library. */
  vaultFile?: string;
  remote?: boolean;
  /** The DJ's device or the computer that has this track. It isn't here. */
  away?: string;
  nativeRow?: string;
  /** Exact file behind a row from another computer, when known. */
  fileId?: string;
};
export type SourceSummary = {
  epoch: number;
  records: number;
  folders: number;
  lists: number;
  missing: number;
  smart: number;
  skipped?: number;
};
export type Library = {
  recording_matches?: [string, string][];
  collections?: Partial<Record<import("./music").Provider, SourceSummary>>;
  beatport?: import("./beatport").View;
  songs: Song[];
  demos: string[];
  practice?: string[];
  root: string;
  qa: string;
  catalog?: Catalog;
  discovery?: {
    installed: boolean;
    files: string[];
    database?: boolean;
    personal?: boolean;
    waveform?: "rgb" | "3band" | null;
  };
  native?: SourceSummary | null;
  changed?: boolean;
  generation?: number;
  totals?: Record<string, number>;
};

// The decks and every library pane share one lookup for this edition.
const maps = new WeakMap<Song[], Map<string, Song>>();
export function songMap(songs: Song[]) {
  let map = maps.get(songs);
  if (!map) {
    map = new Map<string, Song>();
    for (const s of songs) map.set(s.id, s);
    maps.set(songs, map);
  }
  return map;
}
