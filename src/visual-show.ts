import type { Direction } from "./shader/director";
import type { SceneMix } from "./shader/scene-mix";
import {
  parseLayout,
  retired,
  uprightPillars,
  type Zone,
} from "./stage-layout.ts";
import { isVisualClip, validMedia } from "./visual-media.ts";
export { validMedia };

export type Venue = "simple" | "orbit";
export type VisualScene = {
  name: string;
  cornerMark?: false;
  shaderLogo?: boolean;
  streamPreset?: boolean;
  djs?: true;
  sceneMix?: SceneMix;
  size: [number, number];
  zones: Array<{
    id: string;
    rect?: number[];
    uv?: number[];
    content: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
};
export type Program = { revision: number; layout: VisualScene; fadeMs: number };
export type MusicCue = {
  deckId?: string;
  beat: number;
  /** Beats since the phrase started. */
  p64: number;
  bpm: number;
  energy: number;
  build: number;
  drop: number;
  playing: boolean;
};
export type Tag = "build" | "breakdown" | "drop" | "steady";
export type Bank = { name: string; clips: string[] };
export type Draft = {
  draft: VisualScene;
  banks: Bank[];
  bank: number;
  tags: Record<string, Tag>;
  selected: string[];
};
export type SavedLayout = {
  id: string;
  venue: Venue;
  name: string;
  layout: VisualScene;
};
export type SavedLayouts = {
  revision: number;
  items: SavedLayout[];
  /** The first scenes are in. A list without this is from before them. */
  started?: boolean;
};
export type Inventory = {
  savedLayouts?: SavedLayouts;
  savedLayoutsError?: string;
  media: string[];
  layouts: Record<string, VisualScene>;
  shows: Partial<Record<Venue, Program>>;
  library?: Partial<Record<Venue, Draft>>;
  logo?: { src: string | null; on: boolean; size: number; mark?: boolean };
  director?: Direction;
};
export const hasWebcam = (s?: VisualScene) =>
  !!s?.zones.some((z) => z.content === "webcam");
/** Starting capture and revealing a hidden capture both need the DJ's Take. */
export function introducesCapture(
  next: VisualScene,
  live: VisualScene | undefined,
  kind: "webcam" | "window" | "spout",
) {
  const incoming = next.zones.filter((z) => z.content === kind);
  const current = live?.zones.filter((z) => z.content === kind);
  if (!current?.length) return incoming.length > 0;
  const visible = (z: VisualScene["zones"][number]) =>
    !z.bypassed && z.opacity !== 0;
  return incoming.some(visible) && !current.some(visible);
}
/** A reserved strip and old name plates are not editable picture layers. */
export function layerName(z: VisualScene["zones"][number]) {
  if (z.content === "last-track")
    return z.id.replace(/^LastTrack(\d*)$/, "Last track $1").trim();
  if (z.content === "starting-soon") return String(z.text || "Starting soon");
  return z.content === "room-code"
    ? z.id.replace(/^RoomCode(\d*)$/, (_, number) =>
        number ? "Room code " + number : "Room code",
      )
    : z.id;
}

export const layersOf = (s: VisualScene) =>
  s.zones.filter((z) => z.id !== "dmx" && !retired(s, z));
export const usesCornerMark = (s: VisualScene) =>
  s.cornerMark !== false && !s.zones.some((z) => z.content === "mark");
export const sceneTargets = (s: VisualScene) =>
  layersOf(s)
    .filter(
      (z) =>
        !(
          z.overlay &&
          z.content === "waveform" &&
          (s.streamPreset || z.waveStyle === "mix")
        ) &&
        ![
          "deck",
          "mirror",
          "window",
          "blank",
          "chrome",
          "mark",
          "room-code",
          "last-track",
          "starting-soon",
          "djs",
          "webcam",
          "spout",
        ].includes(z.content) &&
        !(z.overlay && z.content === "image"),
    )
    .map((z) => z.id);
/** Shader scenes are cued like clips, under the name "+" and their id. */
export const shaderId = (name: string) =>
  /^\+([a-z0-9-]{1,40})$/.exec(name)?.[1];
/** The clip or shader scene a surface shows. */
export const cueOf = (z: VisualScene["zones"][number]) =>
  z.content === "shader"
    ? "+" + (typeof z.scene === "string" ? z.scene : "auto")
    : typeof z.src === "string" &&
        z.content !== "webcam" &&
        z.content !== "spout"
      ? z.src
      : undefined;
/** The surfaces a tile goes to: the selected ones, but on a single screen the
 * picture itself, never a layer over it. */
export function surfacesOf(s: VisualScene, selected: string[], venue: Venue) {
  const all = sceneTargets(s),
    ids = all.filter((id) => selected.includes(id));
  if (venue === "orbit") return ids;
  const under = s.zones.filter((z) => all.includes(z.id) && !z.overlay),
    drawn = under.filter((z) => z.content === "shader");
  const list = drawn.length ? drawn : under;
  return list.length ? list.map((z) => z.id) : ids;
}
export type EffectChange = Partial<
  Pick<Zone, "effects" | "intensity" | "flashes">
>;
export function footage(scene: VisualScene, selected: string[]) {
  return scene.zones.filter(
    (z) =>
      z.id !== "dmx" &&
      selected.includes(z.id) &&
      ["clip", "image", "webcam", "spout"].includes(z.content),
  );
}
/** Everything the one Intensity control reaches. */
export function reactive(scene: VisualScene, selected: string[]) {
  return [
    ...footage(scene, selected),
    ...scene.zones.filter(
      (z) => selected.includes(z.id) && z.content === "shader",
    ),
  ];
}
export function applyEffects(
  scene: VisualScene,
  selected: string[],
  change: EffectChange,
): VisualScene {
  const targets = new Set(footage(scene, selected));
  const { intensity } = change;
  const shaders = new Set(
    intensity === undefined
      ? []
      : reactive(scene, selected).filter((z) => !targets.has(z)),
  );
  if (!targets.size && !shaders.size) return scene;
  return {
    ...scene,
    zones: scene.zones.map((z) =>
      targets.has(z)
        ? {
            ...z,
            ...change,
            ...(change.effects === "off" ? { flashes: false } : {}),
          }
        : shaders.has(z)
          ? { ...z, intensity }
          : z,
    ),
  };
}
export function assign(
  s: VisualScene,
  ids: string[],
  file: string,
): VisualScene {
  // A cue never takes the DJ's own place. Layout can still change it.
  ids = ids.filter((id) =>
    s.zones.some(
      (z) =>
        z.id === id &&
        z.content !== "webcam" &&
        z.content !== "spout" &&
        z.content !== "mark" &&
        z.content !== "room-code",
    ),
  );
  const scene = shaderId(file);
  if (scene) {
    // Pillars side by side show one wide picture between them.
    const zones = uprightPillars(s.zones, ...s.size, ids);
    const pillars = zones.filter(
      (z) => ids.includes(z.id) && z.style === "pillar",
    );
    return {
      ...s,
      zones: zones.map((z) => {
        if (!ids.includes(z.id) || z.id === "dmx") return z;
        const next: typeof z = { ...z, content: "shader", scene };
        delete next.src;
        // Footage has its own strength. A shader starts with everything.
        if (z.content !== "shader") delete next.intensity;
        if (pillars.includes(z)) {
          next.part = pillars.indexOf(z);
          next.parts = pillars.length;
        }
        return next;
      }),
    };
  }
  if (!validMedia(file)) throw Error("Choose a supported media file.");
  return {
    ...s,
    zones: s.zones.map((z) =>
      ids.includes(z.id) && z.id !== "dmx"
        ? {
            ...z,
            content: isVisualClip(file) ? "clip" : "image",
            src: file,
            ...(z.content === "shader" && { intensity: undefined }),
          }
        : z,
    ),
  };
}
function validBanks(banks: Draft["banks"]) {
  return (
    Array.isArray(banks) &&
    banks.every(
      (b) =>
        b &&
        typeof b.name === "string" &&
        Array.isArray(b.clips) &&
        b.clips.every((c) => typeof c === "string"),
    )
  );
}

export function loadVenue(
  venue: Venue,
  data: Inventory,
  fallback: VisualScene,
): Draft & { program?: Program } {
  const stored = data.library?.[venue];
  const program = data.shows[venue];
  const matches = (layout: VisualScene | undefined) => {
    if (!layout) return false;
    try {
      const l = parseLayout(layout);
      return l.w === fallback.size[0] && l.h === fallback.size[1];
    } catch {
      return false;
    }
  };
  if (program && !matches(program.layout))
    throw Error(
      "Invalid saved Program for " + venue + ". Check visuals-program.json.",
    );
  if (
    stored &&
    (!matches(stored.draft) ||
      !validBanks(stored.banks) ||
      !Array.isArray(stored.selected) ||
      !Number.isInteger(stored.bank))
  )
    throw Error(
      "Invalid saved draft for " + venue + ". Check visuals-library.json.",
    );
  const restore = (s: VisualScene) => {
    const zones = uprightPillars(s.zones, ...s.size);
    return zones === s.zones ? s : { ...s, zones };
  };
  const draft = stored?.draft ?? program?.layout ?? fallback;
  const banks =
    stored?.banks
      ?.filter((b) => typeof b.name === "string" && Array.isArray(b.clips))
      .map((b) => ({ ...b, clips: b.clips.filter(validMedia) })) ?? [];
  if (!banks.length)
    banks.push({ name: "Bank 1", clips: data.media.filter(validMedia) });
  const editable = layersOf(draft);
  const selected = stored?.selected?.filter((id) =>
    editable.some((z) => z.id === id),
  );
  return {
    draft: restore(draft),
    program: program && { ...program, layout: restore(program.layout) },
    banks,
    bank: stored && banks[stored.bank] ? stored.bank : 0,
    tags: stored?.tags ?? {},
    selected: selected?.length ? selected : sceneTargets(draft),
  };
}
export type TakeMode = "fade" | "cut" | number;
export function transitionMs(mode: TakeMode, bpm: number) {
  const beats = mode === "cut" ? 0 : mode === "fade" ? 1 : mode;
  return Math.min(10000, Math.round(beats * (bpm > 0 ? 60000 / bpm : 500)));
}
export function autoCue(prev: MusicCue | undefined, m: MusicCue): Tag | null {
  if (
    !m.playing ||
    !prev?.playing ||
    prev.deckId !== m.deckId ||
    !(m.bpm > 0) ||
    !(m.beat > prev.beat) ||
    m.beat - prev.beat > 4 ||
    !(m.p64 < prev.p64)
  )
    return null;
  return m.drop > 0.2
    ? "drop"
    : m.build > 0.35
      ? "build"
      : m.energy < 0.25
        ? "breakdown"
        : "steady";
}
export function chooseClip(
  clips: string[],
  current: string | undefined,
  tags: Record<string, Tag>,
  tag?: Tag,
) {
  const start = current ? clips.indexOf(current) + 1 : 0;
  const order = [...clips.slice(start), ...clips.slice(0, start)].filter(
    (c) => c !== current,
  );
  return (tag && order.find((c) => tags[c] === tag)) || order[0];
}

export function stillOnCue(start: MusicCue, now: MusicCue, elapsed: number) {
  return (
    now.playing &&
    start.deckId === now.deckId &&
    now.beat >= start.beat &&
    now.beat - start.beat < 1 &&
    elapsed < Math.min(750, 60000 / start.bpm)
  );
}

function checkOutput(layout: VisualScene, venue: Venue) {
  const parsed = parseLayout(layout);
  if (
    !layout.size ||
    (venue === "simple"
      ? parsed.w !== 1280 || parsed.h !== 720
      : parsed.w !== 1920 || parsed.h !== 1080)
  )
    throw Error("Layout does not fit this output");
}

function checkSources(layout: VisualScene, inventory: Inventory) {
  for (const zone of layout.zones) {
    if (zone.content === "spout")
      throw Error("A Spout input needs the DJ’s own Take");
    if (zone.content === "window")
      throw Error("Window sharing requires a manual Take");
    if (zone.content === "webcam")
      throw Error("A webcam layer needs the DJ's own Take");
    for (const file of [zone.src, zone.mask]) {
      if (
        file &&
        (typeof file !== "string" ||
          !validMedia(file) ||
          !inventory.media.includes(file))
      )
        throw Error("Missing scene media");
    }
  }
}

// Resolve names from Stage inventory only. Never accept an agent-provided file
// path, arbitrary layout, or a request to share a window.
export function agentScene(
  input: Record<string, unknown>,
  inventory: Inventory,
) {
  const { venue, name, action, fadeMs = 500 } = input;
  if (venue !== "simple" && venue !== "orbit")
    throw Error("Choose simple or orbit");
  if (action !== "preview" && action !== "take")
    throw Error("Choose preview or take");
  if (typeof name !== "string" || !Object.hasOwn(inventory.layouts, name))
    throw Error("Unknown saved layout");
  if (
    typeof fadeMs !== "number" ||
    !Number.isInteger(fadeMs) ||
    fadeMs < 0 ||
    fadeMs > 10000
  )
    throw Error("Invalid fade duration");
  const layout = inventory.layouts[name];
  checkOutput(layout, venue);
  checkSources(layout, inventory);
  return { venue, layout, fadeMs, action, name } as const;
}
