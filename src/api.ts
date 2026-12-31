import { importedComment } from "./library-notes";
import { displayName } from "./room-identity";
import type { MidiModel } from "./midi-models";
import { trackJoin } from "./analytics-join";
import { sharedControl } from "./room-control";
import { blocked, softwareFader } from "./control-choices";
import { refreshSettings } from "./settings-store";
import type { PhraseMarker, Song } from "./library-data";
import type {
  Side,
  DeckLayout,
  Role,
  Person,
  RoomCard,
  Loading,
  Deck,
  Board,
  Levels,
  Event,
  Audio,
  Room,
  PickupPreferences,
  Snapshot,
} from "./desk-snapshot";
import { displayKey, filterKeys } from "./music";
import { creditQuery } from "./credit-search";
import { stamp } from "./input-source";
import { invoke } from "@tauri-apps/api/core";
export * from "./desk-snapshot";
export type * from "./library-data";

/** Window event: a setting or room changed, maybe by an agent. Views that
 * read a value only when they open listen and read again. */
export const settingsChanged = "selecta-settings";
export function onSettingsChanged(read: () => void) {
  window.addEventListener(settingsChanged, read);
  return () => window.removeEventListener(settingsChanged, read);
}
export { clock, db, HZ } from "./mix-labels";
export const blank = "0".repeat(64);
export const sides: Side[] = [0, 1, 2, 3, 4, 5, 6, 7];
export const defaultSides = sides.slice(0, 4);
export const cssSide = (i: number) => "abcdefgh"[i];
const names: Record<string, string> = {
  solo: "Solo",
  host: "Host",
  friend: "Friend",
  system: "System",
};
export function roleName(
  id: Role,
  group?: { people: Pick<Person, "name" | "role">[] } | null,
) {
  const person = group?.people.find((p) => p.role === id);
  const label = person && displayName(person, group?.people);
  const dj = id === "dj-0" ? "Joining" : id.replace("dj-", "DJ ");
  if (
    label &&
    group?.people.some(
      (p) => p.role !== id && displayName(p, group.people) === label,
    )
  )
    return label + " · " + dj;
  return label || names[id] || dj;
}
/** A listener hears the room but plays only a deck someone passed to them. */
export function listening(s: Pick<Snapshot, "room">) {
  const r = s.room;
  return r?.group?.people.some(
    (p) => p.role === r.role && p.access === "listener",
  );
}
export function mayUse(d: Pick<Deck, "owner">, s: Pick<Snapshot, "room">) {
  const r = s.room;
  if (sharedControl(r)) return true;
  return d.owner ? d.owner === r?.role : !listening(s);
}
/** Only listening keeps this person from this deck. A press on it asks to join. */
export function mayAsk(d: Pick<Deck, "owner">, s: Pick<Snapshot, "room">) {
  return (
    !!listening(s) &&
    !mayUse(d, s) &&
    (!d.owner || !!s.room?.group?.settings?.open_control)
  );
}
export function roomTrack(card: RoomCard, d: Deck): Song {
  // Loading.source identifies the sending DJ. Song.source holds imported cues.
  const { id, title, artist, key } = card;
  return {
    id,
    title,
    artist,
    key,
    marks: d.marks,
    tagged: !d.no_tempo,
    path: "",
    remote: true,
  };
}
// The clock can lift the waiting flag a few frames before the audio transport
// reaches the scheduled load. Keep its exact picture across that handoff.
// Only the waveform gets a provisional length. Play reads the real deck.
export function waveDeck(d: Deck, progress?: Loading | null): Deck {
  if (
    !progress ||
    d.id !== progress.id ||
    !progress.frames ||
    progress.failed ||
    (!progress.waiting && d.length > 0)
  )
    return d;
  return { ...d, pos: progress.focus, length: progress.frames };
}
export const letter = (i: number) => String(i + 1);
export function monitoringCue(s: Snapshot) {
  const h = s.view.phones;
  return (
    !s.review &&
    (s.audio.separate ||
      (!!s.audio.choice.speaker_cue &&
        (h.cue.some(Boolean) || !!h.sampler || !!s.audio.local.mic_cue)))
  );
}
/** Inputs that sound now or can at any moment. A Windows mic that is Off is
 *  neither: going on air splits a recording by itself. */
export function hasInputs(a: Audio) {
  const p = a.choice.asio;
  return (
    (!!a.choice.microphone && (a.local.mic > 0 || !!a.local.mic_cue)) ||
    (!!p && (p.mic != null || p.channels.some((x) => x != null)))
  );
}
/** What only a WAV can hold. A room's replay has the audience mic too. */
export const wavOnly = (s: Pick<Snapshot, "audio" | "room">) =>
  s.room?.role === "solo" && hasInputs(s.audio);
export function external(a: Audio, i: Side) {
  return a.choice.asio?.channels[i] != null && a.local.input[i] === 1;
}
/** How much of a deck's track is here, while some may be missing. */
export const incoming = (room: Room | undefined, i: Side) =>
  room?.group ? room.group.decks[i] : room?.arriving?.[i];
export type Info = {
  frames: number;
  actor: Role;
  replay: boolean;
  wav: boolean;
  /** When the sound began, in Unix milliseconds. */
  started?: number | null;
};
export type Take = {
  name: string;
  folder: string;
  info:
    | (Info & { incomplete?: never })
    | {
        frames: number;
        actor: null;
        wav: boolean;
        replay: false;
        started?: undefined;
        incomplete: string;
      };
  favorite: number | null;
  flags?: number[];
};
export type Moment = {
  at: number;
  favorite: boolean;
  note: string;
  flagged?: boolean;
};
export type Review = {
  notes?: {
    people: Pick<Person, "role" | "name">[];
    tracks: RoomCard[];
    phrases?: {
      at: number;
      side: Side;
      id: string;
      rev: number;
      markers: PhraseMarker[];
      primary: number | null;
    }[];
    leaders?: [number, Role | null][];
  } | null;
  master?: boolean;
  streamed?: boolean;
  timeline_loading?: boolean;
  timeline_error?: string;
  missing_sources?: boolean;
  missing_parts?: boolean;
  moments: Moment[];
  name: string;
  favorite: number | null;
  info: Info;
  events: Event[];
  passages: {
    side: Side;
    id: string;
    start: number;
    end: number;
    bars?: number;
  }[];
  complete: boolean;
};
export type ControllerSettings = import("./jog-tuning").JogSettings & {
  automatic: boolean;
  feedback: boolean;
  remaining: boolean;
  jog_media: boolean;
  fader_start: boolean;
};
export type MidiRow = {
  us: number;
  bytes: [number, number, number];
  target: string | null;
  value: number | null;
  fine: boolean;
  down: boolean;
  bank: [number, number] | null;
};
export type Tap = {
  presses: number;
  releases: number;
  suppressed: number;
  unmatched: number;
  interrupted: number;
  held: boolean;
};
export type JumpCheck = {
  deck: number;
  page: number;
  shift: boolean;
  beats: number[];
  taps: Tap[];
};
export type { MidiModel };
export type DeckRouting = {
  layout: DeckLayout;
  room?: Side[];
  active: [number, number];
  slots: [Side, Side, Side, Side];
};
export type Midi = {
  device?: { model: MidiModel; port: string } | null;
  pickup?: PickupPreferences;
  pinned: boolean;
  check: null | {
    model: MidiModel;
    count: number;
    actions: number;
    unique: number;
    jump: JumpCheck | null;
    dropped: number;
    last: MidiRow | null;
    tail: MidiRow[];
    lamp: Side | null;
    key_step: number;
    meters: {
      state: "idle" | "running" | "sent" | "interrupted";
      samples: number;
    };
  };
  settings: ControllerSettings;
  profile: {
    model: MidiModel | null;
    turn: { side: Side | null; ticks: number } | null;
    device: string | null;
    lights: boolean;
    screen_error?: boolean;
    stopped: boolean;
    notice: string;
    last: string;
  };
  ports: { id: string; label: string }[];
  mapping: {
    routing?: DeckRouting;
    controls: Record<string, { number: number; port: string; status: number }>;
  };
};
export const send = <T = void>(
  cmd: string,
  params: Record<string, unknown> = {},
) => {
  if (blocked(cmd, params))
    return Promise.reject(new Error("This control is locked to hardware."));
  const request = invoke<T>("request", { req: { cmd, ...stamp(cmd, params) } });
  // A paused recording can go 150 ms between snapshots. Refresh on
  // entering or leaving review and when its timeline arrives.
  if (
    (cmd === "playlist" && params.action !== "own") ||
    ["review", "retry", "offline"].includes(cmd)
  )
    return request.then((result) => {
      window.dispatchEvent(new Event("desk-changed"));
      return result;
    });
  if (cmd === "midi_pickup" || cmd === "midi_options" || cmd === "deck_setting")
    return request.then((result) => {
      void refreshSettings().catch(complain);
      return result;
    });
  return cmd === "join" ? trackJoin(request, params.preview === true) : request;
};
// Send the first action immediately. A continuous drag may replace its own
// last unsent position, but never a button press, an edit or another control.
type Pending = {
  cmd: string;
  params: Record<string, unknown>;
  slider?: string;
  signal?: AbortSignal;
  /** True if the desk took it. A refusal is shown, not thrown. */
  done: Promise<true | void>;
};
let tail: Pending | undefined;
export function issue(
  cmd: string,
  params: Record<string, unknown> = {},
  slider?: string,
  signal?: AbortSignal,
) {
  params = stamp(cmd, params);
  if (slider && tail?.slider === slider && !tail.signal?.aborted) {
    tail.params = params;
    tail.signal = signal;
    return tail.done;
  }
  const prev = tail;
  const item: Pending = {
    cmd,
    params,
    slider,
    signal,
    done: Promise.resolve(),
  };
  tail = item;
  const dispatch = () => {
    item.slider = undefined;
    if (item.signal?.aborted) return Promise.resolve();
    return send(item.cmd, item.params)
      .then(() => {
        if (
          !slider &&
          (cmd === "control" ||
            cmd === "play_all" ||
            cmd === "stop_all" ||
            cmd === "mix_pair" ||
            cmd === "phones" ||
            cmd === "mixer" ||
            cmd === "listen" ||
            cmd === "seek")
        )
          window.dispatchEvent(new Event("desk-changed"));
        return true as const;
      })
      .catch(complain);
  };
  item.done = (prev ? prev.done.then(dispatch) : dispatch()).finally(() => {
    if (tail === item) tail = undefined;
  });
  return item.done;
}
// Notices and uncaught errors go to the local log. The native side scrubs
// and rate-limits them.
const note = (text: string) =>
  void send("log", { action: "ui", text }).catch(() => {});
window.addEventListener("error", (e) =>
  note("error: " + String(e.error?.stack ?? e.message)),
);
window.addEventListener("unhandledrejection", (e) =>
  note("unhandled: " + String(e.reason?.stack ?? e.reason)),
);
export const show = (e: unknown) =>
  window.dispatchEvent(
    new CustomEvent("notice", {
      detail: e instanceof Error ? e.message : String(e),
    }),
  );
export type Undo = { text: string; undo: () => Promise<unknown> };
export const offerUndo = (detail: Undo) =>
  window.dispatchEvent(new CustomEvent("undo-offer", { detail }));
export function complain(e: unknown) {
  show(e);
  note("notice: " + String(e));
}
// The log never names people. The room clock logs these by role.
export const roomNotice = (room: Room) =>
  (room.named === room.notice ? show : complain)(room.message);
export function slide(
  i: Side,
  d: Deck,
  op: string,
  value: number,
  signal?: AbortSignal,
) {
  return issue(
    "control",
    { change: { op, side: i, value, id: d.id, rev: d.rev, next_beat: false } },
    [i, d.id, d.rev, op].join("."),
    signal,
  );
}
export function act(i: Side, d: Deck, op: string, value = 0, nextBeat = false) {
  // Eligibility belongs to the instant of the gesture. Never queue a request
  // made on an unprepared edit behind an earlier control.
  if (!d.length && ["play", "cue_on", "seek", "jump"].includes(op)) {
    complain(
      d.id === blank
        ? "Load a track on " + letter(i) + " first"
        : "Wait for Ready on " + letter(i) + ", then press again",
    );
    return Promise.resolve();
  }
  return issue("control", {
    change: {
      op,
      side: i,
      value,
      id: d.id,
      rev: d.rev,
      next_beat: nextBeat,
      ...(op === "play" && softwareFader() && { solo_fader: true }),
      ...(["claim", "offer", "release", "decline"].includes(op)
        ? { pass_id: d.pass_id }
        : {}),
    },
  });
}
export const bpm = (b: Board, i: Side) => {
  const d = b.decks[b.decks[i].sync ? b.decks[i].leader : i];
  const own = d.held_bpm ?? d.marks.bpm * (1 + d.pitch / 100);
  return own * 2 ** (b.decks[i].doubling ?? 0);
};
/** What to show as the BPM: nothing until the track's tempo is known. */
export const knownBpm = (b: Board, i: Side) =>
  b.decks[i].no_tempo ? undefined : bpm(b, i);
/** `started` is when the sound began. Older takes only have their folder's
 * name, from when Selecta got ready to record. */
export const timeLabel = (name: string, started?: number | null) =>
  name === "example"
    ? "Example · Orchard × Wire"
    : new Date(started || Number(name.split("-")[1])).toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short",
      });
export { songMap } from "./library-data";

// Build the search terms once per filter change. Already sorted lists
// can be narrowed without re-sorting thousands of rows for every keypress.
export function filterTracks(
  rows: Song[],
  search: string,
  key: string,
  tempo: string,
  pct: string,
) {
  const query = creditQuery(search);
  const chosen = filterKeys(key);
  const bpm = Number(tempo),
    limit = (bpm * Number(pct)) / 100;
  if (query.empty && !chosen && !bpm) return rows;
  const equivalent = new Map<string, boolean>();
  return rows.filter((s) => {
    if (bpm && (!s.tagged || Math.abs(s.marks.bpm - bpm) > limit)) return false;
    if (chosen) {
      if (!equivalent.has(s.key))
        equivalent.set(s.key, chosen.includes(displayKey(s.key).toLowerCase()));
      if (!equivalent.get(s.key)) return false;
    }
    return (
      query.empty ||
      query.matches(s, () =>
        [
          s.tagGroups?.map((t) => t.name).join(" "),
          importedComment(s),
          s.notes?.track,
          s.listRow?.note,
        ].join(" "),
      )
    );
  });
}

export const channelLevel = (v: Levels, i: Side) =>
  [v.a, v.b, v.c, v.d, v.e, v.f, v.g, v.h][i] ?? 0;
export const meterLevel = (v: Levels, i: Side) =>
  v.pre_fader?.[i] ?? channelLevel(v, i);
