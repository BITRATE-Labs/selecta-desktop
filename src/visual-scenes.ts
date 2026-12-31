import {
  impliesDjs,
  parseLayout,
  streamDjs,
  type Zone,
} from "./stage-layout.ts";
import {
  addMark,
  addRoomCode,
  editZones,
  screenRect,
  withLayers,
} from "./visual-geometry.ts";
import type { Inventory, VisualScene } from "./visual-show.ts";

type Layer = VisualScene["zones"][number];
type Switch = "room" | "waveforms" | "djs" | "logo" | "ticker" | "startingSoon";
type Preset = "live" | "starting-soon";
type Link = {
  available: boolean;
  code?: string;
  enable: (value: boolean) => void;
};
const kinds = {
  room: "room-code",
  waveforms: "waveform",
  djs: "djs",
  ticker: "last-track",
  startingSoon: "starting-soon",
  logo: "mark",
} as const;
const visible = (z: Layer) => !z.bypassed && z.opacity !== 0;
const credits = (z: Layer) => z.content === "deck" && z.display === "playing";

// Drafts replace the zone list on every layer edit. Room grants and logo
// preferences can change independently and must never go into this cache.
type Layers = {
  present: ReadonlySet<string>;
  shown: ReadonlySet<string>;
  playing: boolean;
  soloCredit: boolean;
  sharesWindow: boolean;
};
const summaries = new WeakMap<Layer[], Layers>();

export function sceneLayers({ zones }: VisualScene): Layers {
  const cached = summaries.get(zones);
  if (cached) return cached;
  const present = new Set<string>();
  const shown = new Set<string>();
  let playing = false,
    soloCredit = false,
    sharesWindow = false;
  for (const zone of zones) {
    present.add(zone.content);
    if (zone.id === "laptop" && zone.content === "window") sharesWindow = true;
    if (!visible(zone)) continue;
    shown.add(zone.content);
    if (credits(zone)) {
      playing = true;
      if (zone.titles !== "never") soloCredit = true;
    }
  }
  const summary = { present, shown, playing, soloCredit, sharesWindow };
  summaries.set(zones, summary);
  return summary;
}

export function legacyStream(layout?: VisualScene) {
  return (
    !!layout?.streamPreset && !sceneLayers(layout).present.has("room-code")
  );
}

// Position an overlay in the screen's own coordinate system. A packed screen
// may be rotated or flipped relative to the canvas carrying all the screens.
function bounds(
  front: Zone | undefined,
  size: number[],
  centerY: number,
  height: number,
) {
  const w = front?.lw ?? size[0],
    h = front?.lh ?? size[1];
  const rect = [0, (centerY - height / 2) * h, w, height * h];
  return front ? screenRect(front, rect) : { rect };
}

// The top right of a screen, or all of a wide one.
function djBounds(front: Zone | undefined, size: number[]) {
  const w = front?.lw ?? size[0],
    h = front?.lh ?? size[1];
  const rect =
    w > h * 2.6
      ? [w * 0.03, h * 0.12, w * 0.94, h * 0.76]
      : [w * 0.5, h * 0.05, w * 0.465, h * 0.45];
  return front ? screenRect(front, rect) : { rect };
}

function addCaptionOrWave(
  layout: VisualScene,
  key: "waveforms" | "djs" | "ticker" | "startingSoon",
) {
  if (layout.zones.length >= 64) throw Error("Remove a layer first.");
  const { zones } = parseLayout(layout);
  const front =
    zones.find((z) => z.id === "tv-front") ??
    (zones.some((z) => z.id === "dmx")
      ? zones.find((z) => z.id !== "dmx")
      : undefined);
  const base =
    key === "ticker"
      ? "LastTrack"
      : key === "startingSoon"
        ? "StartingSoon"
        : key === "djs"
          ? "DJs"
          : "Waveform";
  let id = base;
  for (let i = 1; zones.some((z) => z.id === id); i++) id = base + i;
  const ticker = key === "ticker",
    wave = key === "waveforms";
  const position = ticker
    ? bounds(front, layout.size, 0.022, 0.044)
    : wave
      ? bounds(front, layout.size, 0.84, 0.32)
      : key === "djs"
        ? djBounds(front, layout.size)
        : bounds(front, layout.size, 0.5, 0.18);
  const layer: Layer = {
    id,
    content: kinds[key],
    ...position,
    overlay: true,
    inset: 0,
    ...(wave && {
      waveStyle: "mix",
      waveAlign: "bottom",
      waveRows: 4,
      waveBackground: 0,
      titles: "audible",
      beats: 16,
    }),
  };
  return editZones(withLayers(layout, [layer]), [id], {});
}

// Only restore the layers this command hid. A deliberately hidden waveform
// stays hidden when its neighbours are brought back.
function showGroup(
  layout: VisualScene,
  matches: (z: Layer) => boolean,
  on: boolean,
  intro = false,
) {
  const previous =
    on &&
    (intro ||
      layout.zones.some((z) => matches(z) && z.bypassed && !!z.sceneHidden));
  let changed = false;
  const zones = layout.zones.map((z) => {
    if (
      !matches(z) ||
      visible(z) === on ||
      (previous && (intro ? z.sceneHidden !== "intro" : !z.sceneHidden))
    )
      return z;
    changed = true;
    if (!on)
      return { ...z, bypassed: true, sceneHidden: intro ? "intro" : true };
    const next = { ...z };
    delete next.bypassed;
    delete next.sceneHidden;
    if (next.opacity === 0) next.opacity = 1;
    return next;
  });
  return changed ? { ...layout, zones } : layout;
}
/** Give an older stream layout the DJ layer it already shows. */
const withDjs = (layout: VisualScene): VisualScene =>
  impliesDjs(layout)
    ? { ...layout, djs: true, zones: [...layout.zones, streamDjs] }
    : layout;
function changeLayer(
  layout: VisualScene,
  key: Exclude<Switch, "logo">,
  on: boolean,
) {
  const matches = (z: Layer) => z.content === kinds[key];
  if (key === "djs") layout = withDjs(layout);
  if (layout.zones.some(matches)) return showGroup(layout, matches, on);
  if (!on) return layout;
  return key === "room" ? addRoomCode(layout) : addCaptionOrWave(layout, key);
}

export function scenePreset(layout: VisualScene, preset: Preset) {
  const live = preset === "live";
  let next = changeLayer(withDjs(layout), "startingSoon", !live);
  next = changeLayer(next, "waveforms", live);
  return showGroup(
    next,
    (z) => credits(z) || z.content === "last-track" || z.content === "djs",
    live,
    true,
  );
}

function logoVisible(
  draft: VisualScene,
  logo: Inventory["logo"],
  layers: Layers,
) {
  if (logo?.src)
    return draft.shaderLogo ?? (logo.on && layers.shown.has("shader"));
  if (layers.present.has("mark")) return layers.shown.has("mark");
  return draft.cornerMark !== false && logo?.mark !== false;
}

function currentPreset(
  shown: Record<Switch, boolean>,
  playing: boolean,
): Preset | undefined {
  if (!shown.startingSoon) return shown.waveforms ? "live" : undefined;
  if (!shown.waveforms && !shown.ticker && !playing) return "starting-soon";
}

export function sceneControls(
  draft: VisualScene,
  logo: Inventory["logo"],
  link: Link,
  change: (draft: VisualScene) => void,
  stop: () => void,
  warn: (s: string) => void,
) {
  const layers = sceneLayers(draft);
  const legacy = legacyStream(draft);
  const shown = {
    room: legacy ? !!link.code : layers.shown.has(kinds.room),
    waveforms: layers.shown.has(kinds.waveforms),
    djs: impliesDjs(draft) || layers.shown.has(kinds.djs),
    logo: logoVisible(draft, logo, layers),
    ticker: layers.shown.has(kinds.ticker),
    startingSoon: layers.shown.has(kinds.startingSoon),
  };
  const disabled: Partial<Record<Switch, string>> = {};
  if (!link.available && !shown.room) disabled.room = "Public rooms only";
  function update(edit: () => VisualScene) {
    try {
      const next = edit();
      if (next === draft) return;
      parseLayout(next);
      warn("");
      change(next);
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    }
  }
  function toggle(key: Switch, on: boolean) {
    if (disabled[key] || shown[key] === on) return;
    if (key === "room" && legacy) {
      stop();
      link.enable(on);
      return;
    }
    update(() => {
      if (key !== "logo") return changeLayer(draft, key, on);
      if (logo?.src) return { ...draft, shaderLogo: on };
      if (layers.present.has(kinds.logo))
        return showGroup(draft, (z) => z.content === "mark", on);
      if (!on) return { ...draft, cornerMark: false };
      if (logo?.mark === false) return addMark(draft);
      const next = { ...draft };
      delete next.cornerMark;
      return next;
    });
  }
  return {
    preset: currentPreset(shown, layers.playing),
    visible: shown,
    disabled,
    toggle,
    apply: (name: Preset) => update(() => scenePreset(draft, name)),
  };
}
