import type { PadBank, Progress } from "./music";
import type { MidiModel } from "./midi-models";
import type { Marks, Song } from "./library-data";

export type Side = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type DeckLayout = { left: number[]; right: number[] };
export type DeckSlots<T> = T[];
export type Role = "solo" | "host" | "friend" | "system" | `dj-${number}`;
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
  contact?: string;
  color?: [number, number, number];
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
  masked?: boolean;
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
  studio_waiting?: Role[];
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
  marker?: string;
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
  /** Innermost first, the window (0) last. */
  places: [id: number, x: number, y: number][];
  pulse: number;
  seq: number;
};
export type RoomAnnotation =
  | { kind: "chat"; text: string }
  | { kind: "clear_drawings"; all: boolean; include_pinned?: boolean }
  | { kind: "dismiss"; id: number }
  | { kind: "delete_chat"; id: number }
  | { kind: "ping"; places: RoomPointer["places"] }
  | { kind: "set_pin"; id: number; pinned: boolean }
  | {
      kind: "note";
      text: string;
      places: RoomPointer["places"];
      pinned?: boolean;
    }
  | {
      kind: "drawing";
      pinned?: boolean;
      places: RoomPointer["places"];
      points: [number, number][];
      times: number[];
    }
  | { kind: "cut"; deck: import("./shell-rules").DeckTarget };
export type RoomMessage = {
  id: number;
  role: Role;
  message: Extract<RoomAnnotation, { kind: "note" | "drawing" | "cut" }>;
};
export type ChatLine = {
  id: number;
  role: Role;
  text: string;
  /** The room's number for it. */
  message: number;
  /** Who deleted it. The text is gone. */
  deleted?: Role;
};
export type RoomGroup = {
  visits?: {
    kind: "created" | "joined" | "left";
    at_ms: number;
    name: string;
    listener: boolean;
  }[];
  pointers?: RoomPointer[];
  annotations?: RoomMessage[];
  pings?: { id: number; role: Role; places: RoomPointer["places"] }[];
  chat?: ChatLine[];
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
  settings?: Omit<import("./shell-rules").RoomSettings, "split_decks"> & {
    split_decks?: Partial<Record<Role, Side[]>>;
    deck_grants: Role[];
    auto_approve: boolean;
  };
  requests?: Role[];
  /** Only on the owner's desk. */
  nevers?: import("./room-nevers").Nevers;
  reactions?: {
    id: number;
    role: Role;
    kind: Reaction;
    deck?: import("./shell-rules").DeckTarget;
  }[];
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
  waiting_for_timing?: boolean;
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
export type Deck = {
  has_grid?: boolean;
  /** `marks.bpm` is only the default. Nobody knows the tempo yet. */
  no_tempo?: boolean;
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
  /** Off the beat by hand, tempo still matched. */
  loose?: boolean;
  held_bpm?: number;
  /** Frames until `held_bpm` is back at the track's own tempo. */
  returning?: number;
  /** Follows its leader at 2^doubling: -1 for 87 BPM under 174. */
  doubling?: number;
  explicit_sync?: boolean;
  assign: -1 | 0 | 1;
  lock: boolean;
  tempo_lock?: boolean;
  pitch: number;
  range: number;
  trim: number;
  /** Linear gain from Match track loudness. */
  match_gain?: number;
  low: number;
  mid: number;
  high: number;
  color: number;
  fader: number;
  solo_fader?: "waiting" | "raised";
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
  key_preview?: boolean;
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
  response?: { attack_ms: number; recovery_db_s: number; hold_s: number };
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
  /** Who has a room's audience mic. 1 = on, 2 = talkover. */
  mic?: { who: Role; mode: number };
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
  buffering?: boolean;
  playback_issue?: string;
  timeline_loading?: boolean;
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
export type Audio = {
  output_id?: number;
  /** While editing, null means ready on this output. */
  clip_blocked?: string | null;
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
  // Tracks that play while they arrive, outside a room.
  arriving?: (Loading | null)[];
};
export type DeckSettings = {
  stop_memory?: boolean;
  stop_hot?: boolean;
  stop_loops?: boolean;
  stop_sections?: boolean;
  stop_notes?: boolean;
  stop_phrases?: boolean;
  sync: boolean;
  lock: boolean;
  remember: boolean;
  live_eject: boolean;
  smart_load: boolean;
  jog_breaks_sync: boolean;
  solo_fader?: boolean;
  match_loudness?: boolean;
  snap_cue?: boolean;
  phrase_call?: boolean;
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
  paused: boolean;
  waiting_audio: boolean;
  /** Sections in the works. */
  active?: number[];
  error: string | null;
};
export type PickupMode = "catch" | "instant";
export type PickupPreferences = {
  mode: PickupMode;
  overrides: Record<string, PickupMode>;
  curves?: import("./input-curves").ControlCurves;
};
export type MidiPosition = {
  value: number;
  pickup?: "catch" | "instant" | "zero";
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
  do?: string;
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
    /** Memory takes one scan. A processor share takes two. */
    selecta_cpu: number | null;
    selecta_mb: number | null;
    selecta_sampling?: boolean;
  };
};
export type Snapshot = {
  // The recognized controller on this computer. Never sent to a room.
  controller?: MidiModel | null;
  /** Current left and right platters. Indexed like the board, local to this DJ. */
  midi_sides?: [Side, Side];
  midi_layout?: DeckLayout;
  midi_channels?: { preferred: Side[]; custom: boolean; room?: Side[] };
  midi_positions?: Record<string, MidiPosition>;
  /** MIDI Learn or a check has the controller. It moves nothing meanwhile. */
  controller_aside?: boolean;
  controller_review?: number;
  midi_targets?: string[];
  beat_fx_bpm?: number;
  obs?: { connected: boolean; missed: number };
  stems?: {
    available: boolean;
    /** The session is holding new Studio calculations across all decks. */
    paused?: boolean;
    decks: DeckSlots<StemProgress | null>;
    activity?: {
      cpu?: number | null;
      /** Helpers at work, and the sections of all tracks being prepared. */
      workers: number;
      done: number;
      left: number;
      /** For one section on one helper. */
      seconds: number | null;
    } | null;
  };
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
    /** Counts the choices of a mode or page, also of the same one again. */
    chosen: DeckSlots<number>;
    quant: DeckSlots<boolean>;
    lead: Side | null;
    layer: DeckSlots<boolean>;
    dual: [boolean, boolean];
    layer_key: [boolean, boolean];
    shift: DeckSlots<boolean>;
    bend_only: DeckSlots<boolean>;
    beat_blocked?: boolean;
    /** Browser feedback for the Shift Link lamp. Desktop draws it directly. */
    guidance?: boolean;
  };
  navigation?: {
    op: string;
    side: Side;
    value: number;
    track?: [id: string, rev: number];
  }[];
  /** What a listener pressed on a deck they could use as a DJ. */
  press?: { op: string; side: Side; id: string } | null;
  generation: number;
  /** How many of those library changes the DJ asked for. */
  asked?: number;
  checking?: DeckSlots<boolean>;
  // Empty decks that wait for a copy from another computer. Automatic picks
  // skip them. A load the DJ aims at one takes it.
  copying?: DeckSlots<boolean>;
  importing: Progress;
  computers?: { id: string; name: string; online: boolean }[];
  library_paused?: boolean;
  preloading?: boolean;
  library_scanning?: "folders" | "matches";
  grids?: {
    done: number;
    total: number;
    paused: boolean;
    now?: string;
    requested?: string[];
  };
  reanalysis?: string;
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
