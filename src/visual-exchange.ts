import { parseLayout } from "./stage-layout.ts";
import { validMedia, type VisualScene } from "./visual-show.ts";

type Layer = VisualScene["zones"][number];

function copyMedia(z: Layer, zone: Layer, media: (name: string) => string) {
  if (z.content === "clip" && !String(z.src).endsWith(".webm"))
    throw Error("Clip layers require WebM media.");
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
  const zones = scene.zones.map((z, i) => {
    const zone: VisualScene["zones"][number] = { id: z.id, content: z.content };
    for (const key of Object.keys(parsed.zones[i])) {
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
    if (z.content === "text") zone.text = "Text";
    copyMedia(z, zone, media);
    return zone;
  });
  return {
    name: "Shared layout",
    size: scene.size,
    background: scene.background,
    deck_colors: scene.deck_colors,
    zones,
  };
}
export function exportLayout(scene: VisualScene) {
  const files = new Map<string, string>();
  const layout = clean(scene, (name) => {
    if (!validMedia(name)) throw Error("Unsupported layout media.");
    if (!files.has(name))
      files.set(
        name,
        "media-" + (files.size + 1) + name.slice(name.lastIndexOf(".")),
      );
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
    if (!/^media-\d{1,3}\.(webm|png|webp|jpe?g)$/.test(name))
      throw Error("Invalid media slot.");
    slots.add(name);
    return name;
  });
  const parsed = parseLayout(layout);
  if (size[0] === 1920) {
    const strip = parsed.zones.at(-1);
    if (
      !strip ||
      strip.id !== "dmx" ||
      strip.content !== "blank" ||
      strip.color !== "#000000" ||
      strip.x !== 1712 ||
      strip.y !== 0 ||
      strip.w !== 208 ||
      strip.h !== 1080 ||
      parsed.zones.slice(0, -1).some((z) => z.x + z.w > 1712.000001)
    )
      throw Error("Keep the Orbit DMX strip reserved.");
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
export function relink(
  layout: VisualScene,
  picks: Record<string, string>,
  media: string[],
) {
  const result = clean(layout, (slot) => {
    const file = picks[slot];
    if (
      !file ||
      !media.includes(file) ||
      !validMedia(file) ||
      file.endsWith(".webm") !== slot.endsWith(".webm")
    )
      throw Error("Choose local media for each slot.");
    return file;
  });
  parseLayout(result);
  return result;
}
