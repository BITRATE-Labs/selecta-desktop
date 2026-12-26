import { trackJoin } from "./analytics-join";
import { sharedControl } from "./room-control";
import { blocked } from "./control-choices";
import type {
  Catalog,
  Fields,
  Notes,
  Imported,
  PadBank,
  Progress,
} from "./music";
import { displayKey, filterKeys } from "./music";
import { stamp } from "./input-source";
import { invoke } from "@tauri-apps/api/core";
/** Window event: a setting or room changed, maybe by an agent. Views that
 * read a value only when they open listen and read again. */
export const settingsChanged = "selecta-settings";
export function onSettingsChanged(read: () => void) {
  window.addEventListener(settingsChanged, read);
  return () => window.removeEventListener(settingsChanged, read);
}
export const HZ = 48000;
export const blank = "0".repeat(64);
export type Side = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const sides: Side[] = [0, 1, 2, 3, 4, 5, 6, 7];
export const defaultSides = sides.slice(0, 4);
export type DeckSlots<T> = T[];
export const cssSide = (i: number) => "abcdefgh"[i];
export const hotkey = (i: Side, a: string, b: string) =>
  (i >= 4 ? "Ctrl+Alt+" : "") + (i & 2 ? "⇧ " : "") + (i % 2 ? b : a);
export type Role = "solo" | "host" | "friend" | "system" | `dj-${number}`;
const names: Record<string, string> = {
  solo: "Solo",
  host: "Host",
  friend: "Friend",
  system: "System",
};
export type Access = "owner" | "moderator" | "member" | "listener";
export type Reaction = "fire" | "hands" | "heart" | "wow" | "laugh" | "wave";
/** One entry of {cmd: "public_rooms"}. Join with {cmd: "join", invite}. */
export type PublicRoom = {
  room: string;
  key: string;
  name: string;
  dj: string;
  listeners: number;
  started: number;
  app: string;
  network: string;
  requests: boolean;
  invite: string;
  /** Why this app can't join, from the room version check. */
  problem: string | null;
};
export type NetworkVersion = {
  major: number;
  minor: number;
  min_minor: number;
};
export type BuildInfo = { app: string; network: NetworkVersion };
export type Person = {
  build: BuildInfo;
  profile?: { id: string; slug: string };
  access: Access;
  role: Role;
  name: string;
  live: boolean;
  connected: boolean;
  rtt_ms: number;
};
export type RoomCard = Pick<Song, "title" | "artist" | "key" | "id"> & {
  frames: number;
  cue: number;
  drop: number;
};
export type Loading = RoomCard & {
  cue_rev?: number;
  cue_source?: Role;
  deck_cues?: import("./room-cues").DeckCues;
  focus: number;
  waiting: boolean;
  incomplete: boolean;
  failed: boolean;
  waiting_on: Role[];
  prepared: number;
  pages: number;
  source: Role;
  available: [number, number];
  available_ranges?: [number, number][];
  pending_seek?: { at: number; automatic: boolean; ready: boolean; who: Role };
};
export type SampleCut = { source: string; start: number; end: number };
export type SamplePad = {
  index: number;
  key?: number;
  cut: SampleCut;
  name: string;
  ready: boolean;
  failed: boolean;
};
export type RoomPointer = {
  role: Role;
  target: number;
  x: number;
  y: number;
  click: boolean;
  pulse: number;
  seq: number;
};
export type RoomGroup = {
  pointers?: RoomPointer[];
  network: NetworkVersion;
  samples: SamplePad[];
  people: Person[];
  timing: {
    hosted?: boolean;
    leader: Role | null;
    generation: number;
    switched_at: number | null;
    proposal: null | {
      id: number;
      from: Role;
      target: Role;
      step: "offered" | "connecting" | "switching";
    };
  };
  ballot: null | {
    id: number;
    target: Role;
    seconds: number;
    eligible: boolean;
    choice: boolean | null;
    yes: number;
    needed: number;
  };
  settings?: {
    listing: string | null;
    listed: string;
    requests: boolean;
    reactions: boolean;
    open_control?: boolean;
    deck_grants?: Role[];
    close_room?: boolean;
    auto_approve?: boolean;
  };
  requests?: Role[];
  reactions?: { id: number; role: Role; kind: Reaction }[];
  ended:
    | null
    | "removed"
    | "expired"
    | "incompatible"
    | "update_app"
    | "update_room"
    | "full";
  decks: DeckSlots<Loading | null>;
  transfers: {
    title: string;
    source: Role;
    to: Role;
    from_frame: number;
    speculative: boolean;
  }[];
  clock: string;
  phase: string;
  received: number;
  sent: number;
  gaps: number;
  during_play: number;
  timing_bridge_frames?: number;
  waits: {
    frame: number;
    through: number;
    frames: number;
    deck_mask: number;
    recording: boolean;
  }[];
  held: number;
  recovered: number;
  interruption?: {
    kind: "link" | "clock_paused" | "output_behind" | "control_order";
    frame: number;
    recorded_frames: number | null;
    confirmed_through: number;
    since_pulse_ms: number;
    held_frames: number;
    writer_failed: boolean;
  };
  misses: number;
  /** Time the room was out of reach, in all. */
  stalled_ms?: number;
  buffer_ms: number;
  correction: number;
  prefetch: boolean;
};
export function roleName(
  id: Role,
  group?: { people: Pick<Person, "name" | "role">[] } | null,
) {
  const label = group?.people.find((p) => p.role === id)?.name;
  const dj = id === "dj-0" ? "Joining" : id.replace("dj-", "DJ ");
  if (label && group?.people.some((p) => p.name === label && p.role !== id))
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
export function roomTrack(card: RoomCard, d: Deck): Song {
  // Loading.source identifies the sending DJ. Song.source holds imported cues.
  const { id, title, artist, key } = card;
  return {
    id,
    title,
    artist,
    key,
    marks: d.marks,
    tagged: true,
    path: "",
    remote: true,
  };
}
// Only the waveform can use a provisional length. Transport always reads the
// real deck and requires a new Play gesture after the room has caught up.
export function waveDeck(d: Deck, progress?: Loading | null): Deck {
  if (
    !progress ||
    d.id !== progress.id ||
    !progress.frames ||
    !progress.waiting
  )
    return d;
  return { ...d, pos: progress.focus, length: progress.frames };
}
export const letter = (i: number) => String(i + 1);
export type Marks = {
  bar_offset?: number;
  phrase_offset?: number;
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
  bar_offset: number;
  phrase_offset: number;
  phrases: PhraseMarker[];
};
export type Song = {
  roomGrid?: import("./room-cues").GridOrigin;
  energy?: number;
  beatport?: import("./beatport").Recording;
  analysis?: Analysis | null;
  phrases?: PhraseMarker[];
  primary_drop?: number | null;
  phrase_review?: PhraseAnchor[];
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
  mine?: Notes;
  unavailable?: string;
  localPlays?: number;
  sourcePlays?: number;
  privateTrack?: boolean;
  privateList?: boolean;
  remote?: boolean;
  nativeRow?: string;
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
  collections?: Partial<Record<import("./music").Provider, SourceSummary>>;
  beatport?: import("./beatport").View;
  songs: Song[];
  demos: string[];
  practice?: string[];
  links: { ids: string[]; marks: Marks[] }[];
  root: string;
  qa: string;
  catalog?: Catalog;
  discovery?: {
    installed: boolean;
    files: string[];
    database?: boolean;
    personal?: boolean;
  };
  native?: SourceSummary | null;
  changed?: boolean;
  generation?: number;
  totals?: Record<string, number>;
};
export type Deck = {
  has_grid?: boolean;
  id: string;
  rev: number;
  length: number;
  marks: Marks;
  pos: number;
  playing: boolean;
  holding: boolean;
  loop_in: number;
  loop_out: number;
  sync: boolean;
  leader: Side;
  held_bpm?: number;
  explicit_sync?: boolean;
  assign: -1 | 0 | 1;
  lock: boolean;
  tempo_lock?: boolean;
  pitch: number;
  range: number;
  trim: number;
  low: number;
  mid: number;
  high: number;
  color: number;
  fader: number;
  owner: Role | null;
  offered: boolean;
  recipient?: Role | null;
  pass_id?: number;
  starts: number;
  jog?: {
    touch: boolean;
    reverse: boolean;
    slip: boolean;
    frames: number;
    velocity: number;
    pin: number | null;
  };
  key_shift?: number;
  key_pad?: number;
  pad_fx?: number;
  parts?: number;
  detail?: StemSpan;
  part_eq?: boolean;
};
export type EqPoint = {
  hz: number;
  gain: number;
  q: number;
  shape: "low_shelf" | "bell" | "high_shelf";
};
export type Tone = {
  low: number;
  mid: number;
  high: number;
  graphic?: boolean;
  points?: EqPoint[];
};
export type MasterBus = {
  eq: Tone;
  compressor: boolean;
  upward: boolean;
  multiband: boolean;
  limiter: boolean;
  lift_threshold: number;
  lift_max: number;
  lift_ratio: number;
  lift_attack_ms: number;
  lift_release_ms: number;
  lift_makeup: number;
  threshold: number;
  ratio: number;
  attack_ms: number;
  release_ms: number;
  makeup: number;
  ceiling: number;
  recovery_ms: number;
  headroom: number;
  clip: boolean;
  rider: boolean;
  rider_max: number;
  legacy?: boolean;
};
export type Phones = {
  eq?: Tone;
  cue: DeckSlots<boolean>;
  sampler?: boolean;
  master: boolean;
  blend: number;
  level: number;
};
export const fxNames = {
  off: "Off",
  filter: "Filter",
  space: "Space",
  dub_echo: "Dub Echo",
  crush: "Crush",
  pitch: "Pitch",
  noise: "Noise",
} as const;
export type ColorFx = keyof typeof fxNames;
export const effects = Object.keys(fxNames) as ColorFx[];
export type BeatEffect = {
  parts?: number;
  effect: number;
  target: number;
  step: number;
  depth: number;
  on: boolean;
  elapsed: number;
};
export type Board = {
  output?: MasterBus;
  tempo_master?: Side;
  beat_fx?: BeatEffect;
  sampler?: { mask: number; level: number; cuts?: (SampleCut | null)[] };
  decks: DeckSlots<Deck>;
  cross: number;
  master: number;
  fx: ColorFx;
};
export type Levels = {
  pre_fader?: DeckSlots<number>;
  pre_rms?: DeckSlots<number>;
  limiting?: number;
  compression?: number;
  boost?: number;
  /** Signed reduction in dB. Negative values add gain. */
  rider?: number;
  rider_state?:
    | "no_signal"
    | "measuring"
    | "at_level"
    | "peak_guard"
    | "lifting"
    | "cutting";
  bands?: number[][];
  band_peaks?: number[][];
  sampler?: number;
  a: number;
  b: number;
  c: number;
  d: number;
  e?: number;
  f?: number;
  g?: number;
  h?: number;
  master: number;
  phones: number;
};
export type Frame = {
  at: number;
  sampled: number;
  board: Board;
  phones: Phones;
  levels: Levels;
};
export type Event = {
  partEq?: boolean;
  at: number;
  seq: number;
  who: Role;
  change: {
    op: string;
    side: Side;
    value: number;
    id: string;
    cut?: SampleCut;
    partner?: { id: string; rev: number };
    destination?: Side;
  };
};
export type Listen = {
  key: string;
  seeks: number;
  cursor: number;
  playing: boolean;
  inspect: {
    sound: Board;
    displayed: Frame | null;
    row: { levels: Levels; phones: Phones };
    last: Event;
  };
};
export type AsioDevice = {
  driver: string;
  version: number;
  rate: number;
  preferred: number;
  min: number;
  max: number;
  step: number;
  inputs: string[];
  outputs: string[];
};
export type AsioPatch = {
  device: AsioDevice;
  frames: number;
  master: number;
  phones: number | null;
  booth: number | null;
  channels: DeckSlots<number | null>;
  mic: number | null;
};
export type LocalAudio = {
  mic_cue?: boolean;
  mic: number;
  mic_low: number;
  mic_high: number;
  mic_level: number;
  booth: number;
  speakers: number;
  input: DeckSlots<number>;
  line: DeckSlots<boolean>;
};
export type Choice = {
  speaker_cue?: boolean;
  microphone?: string;
  main: string;
  phones: string;
  pair: number;
  asio?: AsioPatch;
};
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
export function external(a: Audio, i: Side) {
  return a.choice.asio?.channels[i] != null && a.local.input[i] === 1;
}
export type Audio = {
  desktop?: { device: string; level: number; connected: boolean } | null;
  microphones?: string[];
  mic_open?: boolean;
  mic_error?: string;
  /** How the mic last went on air: 1 = on, 2 = talkover. */
  mic_mode?: number;
  /** The loudest input sample since the last snapshot. */
  mic_peak?: number;
  detail: string;
  running: boolean;
  continuing?: boolean;
  error: string;
  separate: boolean;
  choice: Choice;
  local: LocalAudio;
  overloads: number;
  devices: { name: string; channels: number; rate: number }[];
};
export type Room = {
  public_id?: string;
  group?: RoomGroup;
  blocked: number;
  role: Role;
  online: boolean;
  invite: string;
  notice: number;
  named: number;
  message: string;
  reconnects: number;
  rtt_ms: number;
  control_scheduled: boolean;
  socket_scheduled: boolean;
  lead_ms: number;
  stale: number;
  missed: number;
  loading_error: ([string, number, string] | null)[];
};
export type DeckSettings = {
  sync: boolean;
  lock: boolean;
  remember: boolean;
  live_eject: boolean;
  smart_load: boolean;
  seek_timeout_ms?: number;
  confirm_close: boolean;
  keep_in_tray: boolean;
  tray_ask: boolean;
  studio: boolean;
  stem_cache: number;
  last: DeckSlots<{
    sync: boolean | null;
    lock: boolean | null;
    assign: number | null;
    bank: PadBank;
    page: number;
  }>;
};
export type StemSpan = { from: number; until: number };
export type StemProgress = {
  id: string;
  rev: number;
  ready: StemSpan[];
  vocals?: [number, number][];
  enabled: boolean;
  preparing: boolean;
  waiting: boolean;
  waiting_audio: boolean;
  active: number | null;
  error: string | null;
};
export type PickupMode = "catch" | "instant";
export type PickupPreferences = {
  mode: PickupMode;
  overrides: Record<string, PickupMode>;
};
export type MidiPosition = {
  value: number;
  waiting: boolean;
  moving?: boolean;
};
/** What the desk found wrong, in words for the DJ. The rules live there. */
export type Trouble = {
  kind: string;
  serious: boolean;
  text: string;
  since: number;
  reading: [name: string, value: string];
  cause?: string;
  do: string;
};
export type Health = {
  items: Trouble[];
  earlier: { kind: string; text: string; count: number; last: number }[];
  numbers: {
    /** Percent. The worst is of the last ten seconds. */
    sound_load: number;
    sound_worst: number;
    sound_worst_5min: number;
    /** The worst of each five seconds, oldest first. */
    sound_history: number[];
    sound_running: boolean;
    playing: number;
    room_delay_ms: number | null;
    room_buffer_ms: number | null;
    record_minutes: number | null;
    window_late: number;
    on_battery: boolean;
    charge: number | null;
    saving_power: boolean;
    cpu: number;
    free_mb: number | null;
    total_mb: number | null;
    /** Null until a second after somebody first looks. */
    selecta_cpu: number | null;
    selecta_mb: number | null;
  };
};
export type Snapshot = {
  // The recognized controller on this computer. Never sent to a room.
  controller?: "FLX4" | "FLX6" | "FLX10" | null;
  midi_positions?: Record<string, MidiPosition>;
  /** MIDI Learn or a check has the controller. It moves nothing meanwhile. */
  controller_aside?: boolean;
  midi_targets?: string[];
  obs?: { connected: boolean; missed: number };
  stems?: { available: boolean; decks: DeckSlots<StemProgress | null> };
  deck_settings: DeckSettings;
  start_with_windows?: boolean;
  headset?: boolean;
  samples?: SamplePad[];
  audition?: number | null;
  cue_preview?: number | null;
  token: number;
  recent: [string, number][];
  pads: {
    banks: DeckSlots<PadBank>;
    pages: DeckSlots<number>;
    flash: DeckSlots<number>;
    quant: DeckSlots<boolean>;
    lead: Side | null;
    layer: DeckSlots<boolean>;
    dual: [boolean, boolean];
    layer_key: [boolean, boolean];
    shift: DeckSlots<boolean>;
    bend_only: DeckSlots<boolean>;
  };
  navigation?: { op: string; side: Side; value: number }[];
  generation: number;
  checking?: DeckSlots<boolean>;
  // Empty decks that wait for a copy from another computer. Automatic picks
  // skip them. A load the DJ aims at one takes it.
  copying?: DeckSlots<boolean>;
  importing: Progress;
  grids?: { done: number; total: number; found: number; paused: boolean };
  late?: number;
  view: Frame;
  plan?: Board;
  review?: Listen;
  record?: [number, boolean, boolean, boolean, number];
  recordings?: {
    active?: string | null;
    /** Space where the open recording goes. `free` is for the next one. */
    active_free?: number | null;
    started?: number | null;
    armed?: [boolean, boolean] | null;
    automatic?: boolean;
    folder: string;
    custom: boolean;
    free: number | null;
    stopped: string | null;
  };
  wait?: number | null;
  drop?: DeckSlots<number | null>;
  audio: Audio;
  room?: Room;
  warning: string;
  /** Only while something is wrong, the most urgent first. */
  health?: Trouble[];
  learning: [string, string] | null;
  /** Controls an agent just changed; present only for a moment after. */
  agent_enabled?: boolean;
  agent_request?: number;
  agent_flash?: { seq: number; target: string; tint?: string | null }[];
  /** Counts setting and room changes; views that read once re-read. */
  settings_rev?: number;
};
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
  missing_parts?: boolean;
  moments: Moment[];
  name: string;
  favorite: number | null;
  info: Info;
  events: Event[];
  passages: { side: Side; id: string; start: number; end: number }[];
  complete: boolean;
};
export type ControllerSettings = {
  automatic: boolean;
  feedback: boolean;
  ticks: number;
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
export type MidiModel = "FLX4" | "FLX6" | "FLX10";
export type Midi = {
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
  return cmd === "join" ? trackJoin(request, params.preview === true) : request;
};
// Send the first action immediately. A continuous drag may replace its own
// last unsent position, but never a button press, an edit or another control.
type Pending = {
  cmd: string;
  params: Record<string, unknown>;
  slider?: string;
  signal?: AbortSignal;
  done: Promise<void>;
};
let tail: Pending | undefined;
export function issue(
  cmd: string,
  params: Record<string, unknown> = {},
  slider?: string,
  signal?: AbortSignal,
) {
  params = stamp(cmd, params);
  if (slider && tail?.slider === slider) {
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
            cmd === "phones" ||
            cmd === "mixer" ||
            cmd === "listen" ||
            cmd === "seek")
        )
          window.dispatchEvent(new Event("desk-changed"));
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
const show = (e: unknown) =>
  window.dispatchEvent(new CustomEvent("notice", { detail: String(e) }));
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
      ...(["claim", "offer", "release", "decline"].includes(op)
        ? { pass_id: d.pass_id }
        : {}),
    },
  });
}
export function clock(frame: number, precise = false) {
  const millis = (Math.max(frame, 0) * 1000) / HZ;
  const total = precise ? Math.round(millis) : Math.floor(millis);
  const m = Math.floor(total / 60000);
  const ms = total % 60000;
  return (
    String(m).padStart(2, "0") +
    ":" +
    String(Math.floor(ms / 1000)).padStart(2, "0") +
    (precise ? "." + String(ms % 1000).padStart(3, "0") : "")
  );
}
export const bpm = (b: Board, i: Side) => {
  const d = b.decks[b.decks[i].sync ? b.decks[i].leader : i];
  return d.held_bpm ?? d.marks.bpm * (1 + d.pitch / 100);
};
export const db = (v: number) =>
  v > 0 ? (20 * Math.log10(v)).toFixed(1) + " dB" : "−∞ dB";
/** `started` is when the sound began. Older takes only have their folder's
 * name, from when Selecta got ready to record. */
export const timeLabel = (name: string, started?: number | null) =>
  name === "example"
    ? "Example · Orchard × Wire"
    : new Date(started || Number(name.split("-")[1])).toLocaleString();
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

// Build the search terms once per filter change. Already sorted lists
// can be narrowed without re-sorting thousands of rows for every keypress.
export function filterTracks(
  rows: Song[],
  search: string,
  key: string,
  tempo: string,
  pct: string,
) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const chosen = filterKeys(key);
  const bpm = Number(tempo),
    limit = (bpm * Number(pct)) / 100;
  if (!words.length && !chosen && !bpm) return rows;
  const equivalent = new Map<string, boolean>();
  return rows.filter((s) => {
    if (bpm && (!s.tagged || Math.abs(s.marks.bpm - bpm) > limit)) return false;
    if (chosen) {
      if (!equivalent.has(s.key))
        equivalent.set(s.key, chosen.includes(displayKey(s.key).toLowerCase()));
      if (!equivalent.get(s.key)) return false;
    }
    if (!words.length) return true;
    const text = [s.artist, s.title, s.meta?.Comments ?? ""]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export const channelLevel = (v: Levels, i: Side) =>
  [v.a, v.b, v.c, v.d, v.e, v.f, v.g, v.h][i] ?? 0;
export const meterLevel = (v: Levels, i: Side) =>
  v.pre_fader?.[i] ?? channelLevel(v, i);
