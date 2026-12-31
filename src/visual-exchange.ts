import { parseLayout } from "./stage-layout.ts";
import { assertOrbitStrip } from "./visual-layout-store.ts";
import {
  browserVisualMedia,
  isVisualClip,
  validMedia,
} from "./visual-media.ts";
import type { VisualScene } from "./visual-show.ts";

type Layer = VisualScene["zones"][number];

function copyMedia(z: Layer, zone: Layer, media: (name: string) => string) {
  if (z.content === "clip" && !isVisualClip(String(z.src)))
    throw Error(
      browserVisualMedia()
        ? "Clip layers require WebM or MP4 media."
        : "Clip layers require WebM media.",
    );
  if (z.content === "clip" || z.content === "image")
    zone.src = media(String(z.src));
  if (z.content === "webcam" && z.shape === "logo")
    zone.src = media(String(z.src));
  if (z.mask) zone.mask = media(String(z.mask));
}

function clean(
  scene: VisualScene,
  media: (name: string) => string,
): VisualScene {
  const parsed = parseLayout(scene);
  // Parsing drops old name plates. Match by layer ID so the next layer
  // keeps its own fields even when reading a layout from an older version.
  const source = new Map(
    scene.zones.filter((z) => z.content !== "badge").map((z) => [z.id, z]),
  );
  const zones = parsed.zones.map((layer) => {
    const z = source.get(layer.id)!;
    const zone: VisualScene["zones"][number] = { id: z.id, content: z.content };
    for (const key of Object.keys(layer)) {
      if (
        !["x", "y", "w", "h", "lw", "lh", "text", "src", "mask"].includes(
          key,
        ) &&
        Object.hasOwn(z, key)
      )
        zone[key] = z[key];
    }
    if (z.rect) zone.rect = z.rect;
    else zone.uv = z.uv;
    if (typeof z.group === "string" && /^[\w -]{1,32}$/.test(z.group))
      zone.group = z.group;
    if (z.content === "window")
      Object.assign(zone, { content: "mirror", split: "dj" });
    if (z.content === "spout") zone.bypassed = true;
    if (z.content === "text") zone.text = "Text";
    copyMedia(z, zone, media);
    return zone;
  });
  return {
    name: "Shared layout",
    size: scene.size,
    ...(parsed.streamPreset && { streamPreset: true }),
    ...(scene.djs === true && { djs: true as const }),
    ...(parsed.shaderLogo === false && { shaderLogo: false }),
    ...(parsed.cornerMark === false && { cornerMark: false as const }),
    background: scene.background,
    deck_colors: scene.deck_colors,
    zones,
  };
}
export function exportLayout(scene: VisualScene) {
  const files = new Map<string, string>();
  const layout = clean(scene, (name) => {
    if (!validMedia(name)) throw Error("Unsupported layout media.");
    if (!files.has(name)) {
      // Shared layouts contain placeholders, never bytes. Keep the v1 video
      // slot readable on desktops that can only supply WebM clips.
      const suffix = isVisualClip(name)
        ? ".webm"
        : name.slice(name.lastIndexOf("."));
      files.set(name, "media-" + (files.size + 1) + suffix);
    }
    return files.get(name)!;
  });
  return { format: "selecta-layout", version: 1, layout };
}
export function readLayout(input: unknown, size: VisualScene["size"]) {
  const data = input as {
    format: string;
    version: number;
    layout: VisualScene;
  };
  if (data?.format !== "selecta-layout" || data.version !== 1)
    throw Error("Choose a Selecta layout file.");
  if (data.layout?.size?.[0] !== size[0] || data.layout.size[1] !== size[1])
    throw Error("Switch to the matching layout template first.");
  const slots = new Set<string>();
  const layout = clean(data.layout, (name) => {
    if (
      !validMedia(name) ||
      !/^media-\d{1,3}\.(webm|mp4|png|webp|jpe?g)$/.test(name)
    )
      throw Error("Invalid media slot.");
    slots.add(name);
    return name;
  });
  const parsed = parseLayout(layout);
  if (size[0] === 1920) {
    assertOrbitStrip(parsed.zones);
    layout.zones[layout.zones.length - 1] = {
      id: "dmx",
      rect: [1712, 0, 208, 1080],
      inset: 0,
      content: "blank",
      color: "#000000",
    };
  }
  return { layout, slots: [...slots] };
}
export function slotFilter(layout: VisualScene, slot: string) {
  const limited = layout.zones.some(
    (z) => z.mask === slot || (z.content === "webcam" && z.src === slot),
  );
  const clip = isVisualClip(slot);
  return (file: string) =>
    validMedia(file) &&
    isVisualClip(file) === clip &&
    (!limited || /\.(webm|png|webp)$/.test(file));
}

export function relink(
  layout: VisualScene,
  picks: Record<string, string>,
  media: string[],
) {
  const result = clean(layout, (slot) => {
    const file = picks[slot];
    if (!file || !media.includes(file) || !slotFilter(layout, slot)(file))
      throw Error("Choose local media for each slot.");
    return file;
  });
  parseLayout(result);
  return result;
}
