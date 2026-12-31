// Stage layout files (<profile>/Stage/<name>.json). Keep browser APIs out so
// Tests/stage-layout.mjs can run this file directly under Node.
import { validSceneMix, type SceneMix } from "./shader/scene-mix.ts";
export const contents = [
  "deck",
  "waveform",
  "blank",
  "text",
  "image",
  // One logical strip cut across several zones (Orbit's ring A + B).
  "ring",
  // A looping muted video from <profile>/Stage/media.
  "clip",
  // A composed VJ picture driven by the decks; `style` picks which.
  "show",
  // A live GPU scene from src/shader/scenes; `scene` names its file.
  "shader",
  // Master spectrum bars, a deck-colour field, a mini DJ + VJ view.
  "spectrum",
  "wash",
  "mirror",
  "window",
  "chrome",
  "mark",
  "room-code",
  "last-track",
  "starting-soon",
  // Who is on stage: a tile for each DJ.
  "djs",
  // The DJ's camera. The layout says how it looks, never which camera it is.
  "webcam",
  "spout",
  // Reserved: parsed and shown as a labelled placeholder.
  "video",
] as const;
export const shapes = ["full", "rounded", "round", "logo"] as const;
export const styles = ["simple", "pillar", "front"] as const;
export const splits = ["dj|vj", "dj", "vj"] as const;
export const washBands = ["low", "mid", "high", "all"] as const;
export const visualEffects = ["off", "pulse", "prism", "impact"] as const;
export type VisualEffect = (typeof visualEffects)[number];
export const defaultIntensity = 0.65;
export type Content = (typeof contents)[number];
/** A 0-based deck index, or the deck ranked by post-fader level. */
export type DeckRef = number | "loudest" | "loudest2";
export const passes = [
  "bloom",
  "zoom",
  "spiral",
  "radial",
  "mirror",
  "mono",
] as const;
export const opacityBands = ["off", "bass", "mid", "high", "energy"] as const;
export const defaultOpacityDepth = 0.75;
export const blends = ["normal", "screen", "add", "multiply"] as const;
export type Zone = {
  bypassed?: boolean;
  sceneHidden?: true;
  blend: (typeof blends)[number];
  stack: (typeof passes)[number][];
  mask: string;
  invertMask: boolean;
  maskFeather: number;
  maskBias: number;
  opacity: number;
  opacityBand: (typeof opacityBands)[number];
  opacityDepth: number;
  overlay: boolean;
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Size of the content before rotation: h x w when turned a quarter. */
  lw: number;
  lh: number;
  rotate: number;
  flip: "" | "h" | "v" | "hv";
  inset: number;
  content: Content;
  /** Watch by default. An OpenDex invitation goes to the DJ entry screen. */
  join?: boolean;
  deck: DeckRef;
  beats: number;
  /** waveform: "left" (default) or "down", drawn upright in the zone. */
  scroll: "left" | "down";
  /** Stream a selected deck or follow the loudest decks in the mix. */
  waveStyle: "standard" | "stream" | "mix";
  /** Only the dark backing, independent of the waveform and its titles. */
  waveBackground?: number;
  waveAlign: "fill" | "top" | "center" | "bottom";
  /** Title and artist in each lane. Off unless the DJ turns them on. */
  trackNames: boolean;
  /** ring: which piece of the strip this zone shows, left to right. */
  part: number;
  parts: number;
  titles: "audible" | "always" | "never";
  display: "standard" | "track" | "playing";
  artSize: number;
  titleScale: number;
  titleLines: number;
  text: string;
  src: string;
  effects: VisualEffect;
  intensity: number;
  flashes: boolean;
  /** blank: a colour, or "transparent" so OBS can show a source below. */
  color: string;
  /** show: which composition. */
  style: (typeof styles)[number];
  /** show: 0-7, shifts the look by phrase so neighbours differ. */
  variant: number;
  /** shader: which scene, or "auto" for the director. `part` of `parts` cuts one picture across screens. */
  scene: string;
  /** spectrum: bar count, 6-30. */
  bands: number;
  /** wash: which band drives the brightness. */
  band: (typeof washBands)[number];
  /** mirror: DJ view, VJ view or both side by side. */
  split: (typeof splits)[number];
  /** webcam: the cut-out. "logo" takes the shape of the picture in `src`. */
  shape: (typeof shapes)[number];
  /** webcam: 1 fills the shape. The pans move the crop, -1 to 1. */
  zoom: number;
  panX: number;
  panY: number;
  mirror: boolean;
  /** webcam: a line round the shape, as a part of its short side. */
  border: number;
  /** "selecta", "deck" for the playing deck, or a colour. */
  borderColor: string;
  glow: number;
  /** webcam: the backdrop colour to remove, or "". */
  key: string;
  keyStrength: number;
};
export type Layout = {
  name: string;
  /** False once a layout manages its own Selecta mark, even after removal. */
  cornerMark?: false;
  shaderLogo?: boolean;
  streamPreset?: boolean;
  /** True once a stream layout has its own DJ layer, even after removal. */
  djs?: true;
  sceneMix?: SceneMix;
  w: number;
  h: number;
  background: string;
  deckColors: string[];
  zones: Zone[];
};

const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const quad = (v: unknown): v is [number, number, number, number] =>
  Array.isArray(v) && v.length === 4 && v.every(finite);

type RawZone = Record<string, unknown>;
type Report = (message: string) => void;
type Rect = [number, number, number, number];
// Four bars at full height plus room for their glow within the layer's clip.
export const markBox = [49, 48] as const;
export function markRect(w: number, h: number, legacy = false): Rect {
  const scale = Math.max(h, (w * 9) / 16) / 480;
  // Retain the corner's original offsets in units of the 24px logo.
  const right = 2.05 * 24 - 16.5,
    bottom = 1.25 * 24;
  const unit = legacy
    ? scale
    : Math.min(
        scale,
        w / (right + markBox[0] / 2),
        h / (bottom + markBox[1] / 2),
      );
  const width = markBox[0] * unit,
    height = markBox[1] * unit;
  const x = w - right * unit - width / 2,
    y = h - bottom * unit - height / 2;
  return [
    legacy ? x : Math.max(0, x),
    legacy ? y : Math.max(0, y),
    width,
    height,
  ];
}

const whole = (n: unknown): n is number =>
  finite(n) && Number.isInteger(n) && n >= 0;

function layoutSize(o: RawZone, bad: Report) {
  let [w, h] = [1280, 720];
  if (o.size !== undefined) {
    const s = o.size;
    if (
      Array.isArray(s) &&
      s.length === 2 &&
      s.every((n) => finite(n) && Number.isInteger(n) && n >= 64 && n <= 3840)
    )
      [w, h] = s as [number, number];
    else bad("size must be [width, height] in whole pixels.");
  }
  return { w, h };
}

function readRect(z: RawZone, w: number, h: number, at: Report) {
  let r: [number, number, number, number] | undefined;
  if (z.rect !== undefined && z.uv !== undefined)
    at("give rect or uv, not both.");
  else if (z.rect !== undefined) {
    if (quad(z.rect)) r = z.rect;
    else at("rect must be [x, y, width, height].");
  } else if (z.uv !== undefined) {
    // Unity UVs start at the bottom left.
    if (quad(z.uv) && z.uv.every((n) => n >= 0 && n <= 1)) {
      const [u0, v0, u1, v1] = z.uv;
      r = [u0 * w, (1 - v1) * h, (u1 - u0) * w, (v1 - v0) * h];
    } else at("uv must be [u0, v0, u1, v1] between 0 and 1.");
  } else at("needs a rect or a uv.");
  if (r) checkBounds(r, w, h, at);
  return r;
}

function checkBounds(r: Rect, w: number, h: number, at: Report) {
  const [x, y, rw, rh] = r;
  if (rw <= 0 || rh <= 0) at("has no area.");
  else if (x < 0 || y < 0 || x + rw > w + 0.01 || y + rh > h + 0.01)
    at(`lies outside the ${w}x${h} frame.`);
}

function readContent(z: RawZone, at: Report) {
  const rotate = z.rotate ?? 0;
  if (!finite(rotate)) at("rotate must be a number of degrees.");
  const flip = z.flip === "vh" ? "hv" : (z.flip ?? "");
  if (!["", "h", "v", "hv"].includes(flip as string))
    at('flip must be "h", "v" or "hv".');
  const content = z.content as Content;
  if (content === "window" && z.id !== "laptop")
    at("Only the laptop can show Selecta.");
  if (!contents.includes(content))
    at("content must be one of " + contents.join(", ") + ".");
  return { rotate, flip, content };
}

function deckFor(z: RawZone, at: Report) {
  let deck: DeckRef = "loudest";
  if (z.deck !== undefined) {
    if (z.deck === "loudest" || z.deck === "loudest2") deck = z.deck;
    else if (
      finite(z.deck) &&
      Number.isInteger(z.deck) &&
      z.deck >= 1 &&
      z.deck <= 16
    )
      deck = z.deck - 1;
    else at('deck must be 1-16, "loudest" or "loudest2".');
  }
  return deck;
}

export function defaultWaveBackground(style: string) {
  return style === "mix" || style === "stream" ? 0 : 1;
}

function waveStack(z: RawZone, at: Report) {
  const { waveBackground, waveAlign = "center", trackNames = false } = z;
  if (typeof trackNames !== "boolean") at("trackNames must be true or false.");
  if (!["fill", "top", "center", "bottom"].some((value) => value === waveAlign))
    at('waveAlign must be "fill", "top", "center" or "bottom".');
  if (
    waveBackground !== undefined &&
    (!finite(waveBackground) || waveBackground < 0 || waveBackground > 1)
  )
    at("waveBackground must be between 0 and 1.");
  return {
    waveBackground: waveBackground as number | undefined,
    trackNames: trackNames === true,
    waveAlign: waveAlign as Zone["waveAlign"],
  };
}

function waveform(z: RawZone, content: Content, at: Report) {
  const deck = deckFor(z, at);
  const beats = z.beats ?? (content === "deck" ? 8 : 16);
  if (!finite(beats) || beats < 2 || beats > 64)
    at("beats must be between 2 and 64.");
  const scroll = z.scroll ?? "left";
  if (scroll !== "left" && scroll !== "down")
    at('scroll must be "left" or "down".');
  const waveStyle = z.waveStyle ?? "standard";
  if (waveStyle !== "standard" && waveStyle !== "stream" && waveStyle !== "mix")
    at('waveStyle must be "standard", "stream" or "mix".');
  return {
    deck,
    beats: finite(beats) ? beats : 16,
    scroll: scroll === "down" ? "down" : "left",
    waveStyle: waveStyle as Zone["waveStyle"],
    ...waveStack(z, at),
  } as const;
}

function strip(z: RawZone, content: Content, at: Report) {
  const parts = z.parts ?? (content === "shader" ? 1 : 2),
    part = z.part ?? 0;
  if (!whole(parts) || parts < 1 || parts > 8 || !whole(part) || part >= parts)
    at("part must be 0 up to parts - 1 (parts 1-8).");
  return {
    part: whole(part) ? part : 0,
    parts: whole(parts) && parts >= 1 ? parts : 1,
  };
}

export const trackCardDefaults = {
  artSize: 0.18,
  titleScale: 1,
  titleLines: 2,
};

function cardSettings(z: RawZone, at: Report) {
  const {
    artSize = trackCardDefaults.artSize,
    titleScale = trackCardDefaults.titleScale,
    titleLines = trackCardDefaults.titleLines,
  } = z;
  if (!finite(artSize) || artSize < 0 || artSize > 0.4)
    at("artSize must be between 0 and 0.4.");
  if (!finite(titleScale) || titleScale < 0.65 || titleScale > 1.5)
    at("titleScale must be between 0.65 and 1.5.");
  if (!whole(titleLines) || titleLines < 1 || titleLines > 3)
    at("titleLines must be 1, 2 or 3.");
  return {
    artSize: artSize as number,
    titleScale: titleScale as number,
    titleLines: titleLines as number,
  };
}

function captions(z: RawZone, content: Content, at: Report) {
  const titles = z.titles ?? "audible";
  const display = z.display ?? "standard";
  if (display !== "standard" && display !== "track" && display !== "playing")
    at('display must be "standard", "track" or "playing".');
  if (!["audible", "always", "never"].includes(titles as string))
    at('titles must be "audible", "always" or "never".');
  const text = z.text ?? "";
  if (typeof text !== "string" || text.length > 80)
    at("text must be up to 80 characters.");
  else if (content === "text" && !text.trim()) at("needs some text.");
  return {
    ...cardSettings(z, at),
    titles: titles as Zone["titles"],
    display: display as Zone["display"],
    text: typeof text === "string" ? text : "",
  };
}

function source(z: RawZone, content: Content, at: Report) {
  const src = z.src ?? "";
  if (
    content === "image" &&
    (typeof src !== "string" ||
      !/^[a-z0-9-]{1,40}\.(png|jpe?g|webp)$/.test(src))
  )
    at("src must name a .png, .jpg or .webp in the Stage folder.");
  if (
    content === "clip" &&
    (typeof src !== "string" ||
      !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$/.test(src))
  )
    at("src must name a video file in the Stage/media folder.");
  return src;
}

function cropFor(z: RawZone, at: Report) {
  const within = (name: string, normal: number, low: number, high: number) => {
    const v = z[name] ?? normal;
    if (finite(v) && v >= low && v <= high) return v;
    at(`${name} must be between ${low} and ${high}.`);
    return normal;
  };
  const crop = {
    zoom: within("zoom", 1, 1, 4),
    panX: within("panX", 0, -1, 1),
    panY: within("panY", 0, -1, 1),
    border: within("border", 0, 0, 0.1),
    glow: within("glow", 0, 0, 1),
    keyStrength: within("keyStrength", 0.4, 0, 1),
  };
  return crop;
}

function camera(z: RawZone, content: Content, src: unknown, at: Report) {
  const shape = z.shape ?? "full",
    borderColor = z.borderColor ?? "selecta",
    key = z.key ?? "",
    mirror = z.mirror ?? false;
  if (!shapes.includes(shape as Zone["shape"]))
    at("shape must be one of " + shapes.join(", ") + ".");
  if (
    content === "webcam" &&
    shape === "logo" &&
    (typeof src !== "string" || !/^[a-z0-9-]{1,40}\.(png|webp)$/.test(src))
  )
    at("src must name a .png or .webp logo in the Stage folder.");
  const crop = cropFor(z, at);
  checkBorder(mirror, borderColor, key, at);
  return {
    ...crop,
    shape: shape as Zone["shape"],
    mirror: mirror === true,
    borderColor: borderColor as string,
    key: key as string,
  };
}
function checkBorder(
  mirror: unknown,
  borderColor: unknown,
  key: unknown,
  at: Report,
) {
  if (typeof mirror !== "boolean") at("mirror must be true or false.");
  if (
    typeof borderColor !== "string" ||
    !(["selecta", "deck"].includes(borderColor) || hex.test(borderColor))
  )
    at("borderColor must be selecta, deck or a colour like #39dce2.");
  if (typeof key !== "string" || (key && !/^#[0-9a-f]{6}$/i.test(key)))
    at("key must be a colour like #00ff00.");
}

function colour(z: RawZone, content: Content, at: Report) {
  const color = z.color ?? "#000000";
  if (
    typeof color !== "string" ||
    !(hex.test(color) || (content === "blank" && color === "transparent"))
  )
    at(
      content === "blank"
        ? 'color must be like #000000 or "transparent".'
        : "color must be like #000000.",
    );
  return typeof color === "string" ? color : "#000000";
}

function layerVisibility(z: RawZone, at: Report) {
  if (z.bypassed !== undefined && typeof z.bypassed !== "boolean")
    at("bypassed must be true or false.");
  if (z.id === "dmx" && z.bypassed === true)
    at("The reserved DMX strip cannot be hidden.");
  return {
    ...(z.bypassed === true && { bypassed: true }),
    ...(z.bypassed === true &&
      z.sceneHidden === true && { sceneHidden: true as const }),
  };
}
function layer(z: RawZone, at: Report) {
  const blend = z.blend ?? "normal",
    opacity = z.opacity ?? 1,
    opacityBand = z.opacityBand ?? "off",
    opacityDepth = z.opacityDepth ?? defaultOpacityDepth;
  const visibility = layerVisibility(z, at);
  if (!blends.includes(blend as Zone["blend"]))
    at("blend must be normal, screen, add or multiply.");
  if (!finite(opacity) || opacity < 0 || opacity > 1)
    at("opacity must be between 0 and 1.");
  if (!opacityBands.includes(opacityBand as Zone["opacityBand"]))
    at("opacityBand must be off, bass, mid, high or energy.");
  if (!finite(opacityDepth) || opacityDepth < 0 || opacityDepth > 1)
    at("opacityDepth must be between 0 and 1.");
  return {
    ...visibility,
    blend: blend as Zone["blend"],
    // The draft keeps the fader position while the layer is hidden.
    opacity: z.bypassed ? 0 : (opacity as number),
    opacityBand: opacityBand as Zone["opacityBand"],
    opacityDepth: opacityDepth as number,
  };
}

function validMask(mask: unknown) {
  return (
    typeof mask === "string" &&
    (mask === "" ||
      /^[a-z0-9-]{1,40}\.(png|webp)$/.test(mask) ||
      /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,73}\.webm$/.test(mask))
  );
}

function maskFor(z: RawZone, at: Report) {
  const mask = z.mask ?? "",
    maskFeather = z.maskFeather ?? 0,
    maskBias = z.maskBias ?? 0,
    stack = z.stack ?? [];
  if (!finite(maskFeather) || maskFeather < 0 || maskFeather > 1)
    at("maskFeather must be between 0 and 1.");
  if (!finite(maskBias) || maskBias < -1 || maskBias > 1)
    at("maskBias must be between -1 and 1.");
  if (!validMask(mask)) at("Choose a PNG, WebP or WebM mask.");
  if (
    !Array.isArray(stack) ||
    stack.length > 6 ||
    stack.some((v) => !passes.includes(v))
  )
    at("stack must contain up to six supported effects.");
  return {
    mask: mask as string,
    invertMask: z.invertMask === true,
    maskFeather: maskFeather as number,
    maskBias: maskBias as number,
    stack: stack as Zone["stack"],
    overlay: z.overlay === true,
  };
}

function effectsFor(z: RawZone, content: Content, at: Report) {
  const effects = z.effects ?? "off";
  if (!visualEffects.includes(effects as VisualEffect))
    at("effects must be one of " + visualEffects.join(", ") + ".");
  const intensity =
    z.intensity ?? (content === "shader" ? 1 : defaultIntensity);
  if (!finite(intensity) || intensity < 0 || intensity > 1)
    at("intensity must be between 0 and 1.");
  const flashes = z.flashes ?? false;
  if (typeof flashes !== "boolean") at("flashes must be true or false.");
  return {
    effects: effects as VisualEffect,
    intensity: finite(intensity) ? intensity : defaultIntensity,
    flashes: flashes === true,
  };
}

function sceneFor(z: RawZone, content: Content, style: unknown, at: Report) {
  if (!styles.includes(style as Zone["style"]))
    at("style must be one of " + styles.join(", ") + ".");
  const scene = z.scene ?? (content === "shader" ? "auto" : "");
  if (
    typeof scene !== "string" ||
    (content === "shader" && !/^[a-z0-9-]{1,40}$/.test(scene))
  )
    at("scene must name a shader scene.");
  const variant = z.variant ?? 0;
  if (!whole(variant) || variant > 7) at("variant must be a whole number 0-7.");
  return {
    style: style as Zone["style"],
    variant: whole(variant) ? variant : 0,
    scene: typeof scene === "string" ? scene : "",
  };
}
function meters(z: RawZone, at: Report) {
  const bands = z.bands ?? 30;
  if (!whole(bands) || bands < 6 || bands > 30)
    at("bands must be a whole number 6-30.");
  const band = z.band ?? "low";
  if (!washBands.includes(band as Zone["band"]))
    at("band must be one of " + washBands.join(", ") + ".");
  const split = z.split ?? "dj|vj";
  if (!splits.includes(split as Zone["split"]))
    at("split must be one of " + splits.join(", ") + ".");
  return {
    bands: whole(bands) ? bands : 30,
    band: band as Zone["band"],
    split: split as Zone["split"],
  };
}

function roomCode(z: RawZone, content: Content, at: Report) {
  if (content !== "room-code") return {};
  if (z.join !== undefined && typeof z.join !== "boolean")
    at("join must be true or false.");
  return { join: z.join === true };
}

function readZone(
  z: RawZone,
  name: string,
  w: number,
  h: number,
  at: Report,
): Zone | undefined {
  const r = readRect(z, w, h, at);
  const { rotate, flip, content } = readContent(z, at);
  const invitation = roomCode(z, content, at);
  const wave = waveform(z, content, at);
  const piece = strip(z, content, at);
  const labels = captions(z, content, at);
  const src = source(z, content, at);
  const webcam = camera(z, content, src, at);
  const color = colour(z, content, at);
  const style = z.style ?? "simple";
  const opacity = layer(z, at);
  const mask = maskFor(z, at);
  const effects = effectsFor(z, content, at);
  const show = sceneFor(z, content, style, at);
  const meter = meters(z, at);
  if (!r) return;
  const turn = Math.round((finite(rotate) ? rotate : 0) / 90);
  const quarter = Math.abs(turn) % 2 === 1;
  const inset = z.inset ?? 6;
  if (!finite(inset) || inset < 0 || inset * 4 > Math.min(r[2], r[3]))
    at("inset must be at least 0 and leave room for the content.");
  return {
    id: name,
    x: r[0],
    y: r[1],
    w: r[2],
    h: r[3],
    lw: quarter ? r[3] : r[2],
    lh: quarter ? r[2] : r[3],
    rotate: finite(rotate) ? rotate : 0,
    flip: flip as Zone["flip"],
    inset: finite(inset) ? inset : 6,
    content,
    ...invitation,
    ...wave,
    ...piece,
    ...labels,
    src: typeof src === "string" ? src : "",
    ...opacity,
    ...mask,
    ...effects,
    color,
    ...show,
    ...meter,
    ...webcam,
  };
}

function palette(o: RawZone, bad: Report) {
  const background = o.background ?? "#05080c";
  if (typeof background !== "string" || !hex.test(background))
    bad("background must be a colour like #05080c.");
  const deckColors = o.deck_colors ?? [
    "#39dce2",
    "#ff9853",
    "#bd9aff",
    "#61e3a2",
  ];
  if (
    !Array.isArray(deckColors) ||
    !deckColors.length ||
    !deckColors.every((c) => typeof c === "string" && hex.test(c))
  )
    bad("deck_colors must be a list of colours like #39dce2.");
  return { background, deckColors };
}

/** Early video layouts turned alternating clips to fill the pillars. A
 * replacement shader inherited those turns along with the missing style.
 * Match the entire packed pattern so an editor's own rotations win. */
export function uprightPillars<T extends RawZone>(
  zones: T[],
  w: number,
  h: number,
  cue?: string[],
): T[] {
  if (w !== 1920 || h !== 1080) return zones;
  const pillars = [0, 1, 2, 3].map((i) =>
    zones.find((z) => z?.id === "tv-" + (i + 1)),
  );
  if (
    !pillars.every(
      (z, i): z is T =>
        !!z &&
        Array.isArray(z.rect) &&
        z.rect.length === 4 &&
        z.rect.every((n, j) => n === [352 * i, 0, 344, 774][j]) &&
        (z.style === "pillar"
          ? z.rotate === 0
          : z.style === undefined && z.rotate === (i % 2 ? 270 : 90)),
    )
  )
    return zones;
  const targets = pillars.filter((z) =>
    cue
      ? cue.includes(String(z.id))
      : z.content === "shader" &&
        z.style === undefined &&
        z.parts === undefined &&
        z.part === undefined,
  );
  if (!targets.some((z) => z.style === undefined)) return zones;
  const wide =
    !cue &&
    targets.length === 4 &&
    targets.every((z) => z.scene === targets[0].scene);
  return zones.map((z) => {
    const i = targets.indexOf(z);
    if (i < 0) return z;
    return {
      ...z,
      style: "pillar",
      rotate: 0,
      ...(wide && { part: i, parts: 4 }),
    };
  });
}

/** The credits of the first Stream layouts. The waveforms carry the names now.
 * A layer the DJ moved, resized or set to always show is theirs. */
export const retired = (o: { streamPreset?: unknown }, z: RawZone) =>
  z.content === "badge" ||
  (o.streamPreset === true &&
    z.id === "Playing1" &&
    z.display === "playing" &&
    z.titles !== "always" &&
    ["45,151,538,227", "45,247,333,259"].includes(String(z.rect)));

function layoutZones(
  o: Record<string, unknown>,
  w: number,
  h: number,
  bad: Report,
) {
  const zones: Zone[] = [];
  const ids = new Set<string>();
  if (!Array.isArray(o.zones) || !o.zones.length || o.zones.length > 64)
    bad("zones must be a list of 1 to 64 zones.");
  else
    uprightPillars(o.zones as RawZone[], w, h).forEach((raw: unknown, i) => {
      const z = (raw ?? {}) as Record<string, unknown>;
      // Older layouts carry a name plate. The mark in the corner replaced it.
      if (retired(o, z)) return;
      const id = z.id;
      const name =
        typeof id === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(id)
          ? id
          : "#" + (i + 1);
      const at = (s: string) => bad(`Zone ${name}: ${s}`);
      if (name.startsWith("#")) at("id must be 1-32 letters, digits, - or _.");
      else if (ids.has(name)) at("id is used twice.");
      ids.add(name);
      const zone = readZone(z, name, w, h, at);
      if (zone) zones.push(zone);
    });
  return zones;
}

function validateScene(o: Record<string, unknown>, bad: Report) {
  if (o.shaderLogo !== undefined && typeof o.shaderLogo !== "boolean")
    bad("shaderLogo must be true or false.");
  const sceneMix = o.sceneMix;
  if (sceneMix !== undefined && !validSceneMix(sceneMix))
    bad("Unknown scene transitions, glitches or timing.");
  return sceneMix;
}

/** The DJ layer of a 1280 x 720 stream, above the waveforms. */
export const streamDjs = {
  id: "DJs",
  content: "djs",
  rect: [640, 36, 595, 324],
  overlay: true,
  inset: 0,
};
/** A stream layout from before the DJ layer shows one all the same. */
export const impliesDjs = (o: {
  streamPreset?: unknown;
  djs?: unknown;
  zones?: unknown;
}) =>
  o.streamPreset === true &&
  o.djs !== true &&
  Array.isArray(o.zones) &&
  o.zones.length < 64 &&
  !o.zones.some((z) => z?.content === "djs" || z?.id === streamDjs.id);

/** Throws an Error listing every problem, one per line. */
export function parseLayout(input: unknown): Layout {
  const problems: string[] = [];
  const bad = (s: string) => void problems.push(s);
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("The layout is not a JSON object.");
  const o = input as Record<string, unknown>;
  const { w, h } = layoutSize(o, bad);
  const { background, deckColors } = palette(o, bad);
  const sceneMix = validateScene(o, bad);
  const stream = w === 1280 && h === 720 && o.streamPreset === true;
  const zones = layoutZones(
    stream && impliesDjs(o)
      ? { ...o, zones: [...(o.zones as RawZone[]), streamDjs] }
      : o,
    w,
    h,
    bad,
  );
  if (problems.length) throw Error(problems.join("\n"));
  return {
    name: typeof o.name === "string" ? o.name : "layout",
    ...((o.cornerMark === false || zones.some((z) => z.content === "mark")) && {
      cornerMark: false as const,
    }),
    ...(stream && { streamPreset: true }),
    ...(o.djs === true && { djs: true as const }),
    ...(typeof o.shaderLogo === "boolean" && { shaderLogo: o.shaderLogo }),
    ...(sceneMix !== undefined && { sceneMix: sceneMix as SceneMix }),
    w,
    h,
    background: background as string,
    deckColors: deckColors as string[],
    zones,
  };
}
