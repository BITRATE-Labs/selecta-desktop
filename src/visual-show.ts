import { parseLayout, type Zone } from "./stage-layout.ts";

export type Venue = "simple" | "orbit";
export type VisualScene = {
  name: string;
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
export type Inventory = {
  media: string[];
  layouts: Record<string, VisualScene>;
  shows: Partial<Record<Venue, Program>>;
  library?: Partial<Record<Venue, Draft>>;
  limitFlashing?: boolean;
  logo?: { src: string | null; use: "selecta" | "yours" | "both" };
};
export const validMedia = (name: string) =>
  /^(?:[a-z0-9-]{1,40}\.(?:png|webp|jpe?g)|[A-Za-z0-9_-][A-Za-z0-9._-]{0,73}\.webm)$/.test(
    name,
  );
export const sceneTargets = (s: VisualScene) =>
  s.zones
    .filter(
      (z) =>
        !["deck", "mirror", "window", "blank", "badge", "chrome"].includes(
          z.content,
        ) &&
        !(z.overlay && z.content === "image") &&
        z.id !== "dmx",
    )
    .map((z) => z.id);
/** Shader scenes are cued like clips, under the name "+" and their id. */
export const shaderId = (name: string) =>
  /^\+([a-z0-9-]{1,40})$/.exec(name)?.[1];
/** The clip or shader scene a surface shows. */
export const cueOf = (z: VisualScene["zones"][number]) =>
  z.content === "shader"
    ? "+" + (typeof z.scene === "string" ? z.scene : "auto")
    : typeof z.src === "string"
      ? z.src
      : undefined;
/** A venue layout with a shader scene on every generated picture. */
export function withShader(s: VisualScene, scene: string): VisualScene {
  const ids = s.zones
    .filter((z) => z.content === "show" || z.content === "ring")
    .map((z) => z.id);
  return assign(s, ids, "+" + scene);
}
export type EffectChange = Partial<
  Pick<Zone, "effects" | "intensity" | "flashes">
>;
export function footage(scene: VisualScene, selected: string[]) {
  return scene.zones.filter(
    (z) =>
      z.id !== "dmx" &&
      selected.includes(z.id) &&
      (z.content === "clip" || z.content === "image"),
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
  const scene = shaderId(file);
  if (scene) {
    // Pillars side by side show one wide picture between them.
    const pillars = s.zones.filter(
      (z) => ids.includes(z.id) && z.style === "pillar",
    );
    return {
      ...s,
      zones: s.zones.map((z) => {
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
            content: file.endsWith(".webm") ? "clip" : "image",
            src: file,
            ...(z.content === "shader" && { intensity: undefined }),
          }
        : z,
    ),
  };
}
export function loadVenue(
  venue: Venue,
  data: Inventory,
  fallback: VisualScene,
): Draft & { program?: Program } {
  const stored = data.library?.[venue];
  const saved =
    data.layouts[venue === "simple" ? "eclipse-esrr" : "eclipse-orbit"];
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
      !Array.isArray(stored.banks) ||
      !stored.banks.every(
        (b) =>
          b &&
          typeof b.name === "string" &&
          Array.isArray(b.clips) &&
          b.clips.every((c) => typeof c === "string"),
      ) ||
      !Array.isArray(stored.selected) ||
      !Number.isInteger(stored.bank))
  )
    throw Error(
      "Invalid saved draft for " + venue + ". Check visuals-library.json.",
    );
  const draft =
    stored && matches(stored.draft)
      ? stored.draft
      : saved && matches(saved)
        ? saved
        : (program?.layout ?? fallback);
  const banks =
    stored?.banks
      ?.filter((b) => typeof b.name === "string" && Array.isArray(b.clips))
      .map((b) => ({ ...b, clips: b.clips.filter(validMedia) })) ?? [];
  if (!banks.length)
    banks.push({ name: "Bank 1", clips: data.media.filter(validMedia) });
  const selected = stored?.selected?.filter(
    (id) => id !== "dmx" && draft.zones.some((z) => z.id === id),
  );
  return {
    draft,
    program,
    banks,
    bank: stored && banks[stored.bank] ? stored.bank : 0,
    tags: stored?.tags ?? {},
    selected: selected?.length ? selected : sceneTargets(draft),
  };
}
export function transitionMs(mode: "fade" | "cut", bpm: number) {
  return mode === "cut" ? 0 : bpm > 0 ? Math.round(60000 / bpm) : 500;
}
export function autoCue(prev: MusicCue | undefined, m: MusicCue): Tag | null {
  if (
    !m.playing ||
    !prev?.playing ||
    prev.deckId !== m.deckId ||
    !(m.bpm > 0) ||
    !(m.beat > prev.beat) ||
    m.beat - prev.beat > 4 ||
    Math.floor(m.beat / 64) === Math.floor(prev.beat / 64)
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
  const parsed = parseLayout(layout);
  if (
    !layout.size ||
    (venue === "simple"
      ? parsed.w !== 1280 || parsed.h !== 720
      : parsed.w !== 1920 || parsed.h !== 1080)
  )
    throw Error("Layout does not fit this output");
  for (const zone of layout.zones) {
    if (zone.content === "window")
      throw Error("Window sharing requires a manual Take");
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
  return { venue, layout, fadeMs, action, name } as const;
}
