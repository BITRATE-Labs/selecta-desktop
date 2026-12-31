import { markRect, parseLayout, retired } from "./stage-layout.ts";
import { ringMedia } from "./stage-live.ts";
import { layersOf, usesCornerMark, type VisualScene } from "./visual-show.ts";

type Surface = VisualScene["zones"][number];
type Size = VisualScene["size"];

// The lighting encoder owns the last slot, even when graphics don't overlap it.
export function withLayers(scene: VisualScene, layers: Surface[]) {
  const zones = scene.zones.slice();
  const strip = zones.findIndex((z) => z.id === "dmx");
  zones.splice(strip < 0 ? zones.length : strip, 0, ...layers);
  return { ...scene, zones };
}

/** On packed layouts start on the front display, inheriting its orientation. */
export function addRoomCode(scene: VisualScene) {
  if (scene.zones.length >= 64) throw Error("Remove a layer first.");
  const layout = parseLayout(scene);
  const front =
    layout.zones.find((z) => z.id === "tv-front") ??
    (layout.zones.some((z) => z.id === "dmx")
      ? layout.zones.find((z) => z.id !== "dmx")
      : undefined);
  let id = "RoomCode";
  for (let i = 2; scene.zones.some((z) => z.id === id); i++)
    id = "RoomCode" + i;
  const scale = front
    ? Math.min(front.lw / 660, front.lh / 230)
    : Math.min(layout.w / 1280, layout.h / 720);
  const w = 289 * scale,
    h = 86 * scale;
  const [width, height] = front && front.rotate % 180 !== 0 ? [h, w] : [w, h];
  const rect = front
    ? [
        front.x + (front.w - width) / 2,
        front.y + (front.h - height) / 2,
        width,
        height,
      ]
    : [layout.w * 0.035, layout.h * 0.05, width, height];
  const layer = {
    id,
    content: "room-code",
    overlay: true,
    inset: 0,
    rect,
    join: false,
    ...(front && { rotate: front.rotate, flip: front.flip }),
  };
  return editZones(withLayers(scene, [layer]), [id], {});
}

/** Map a rectangle on a screen back onto the packed output. */
export function screenRect(
  front: ReturnType<typeof parseLayout>["zones"][number],
  [x, y, w, h]: number[],
) {
  const dx = (x + w / 2 - front.lw / 2) * (front.flip.includes("h") ? -1 : 1);
  const dy = (y + h / 2 - front.lh / 2) * (front.flip.includes("v") ? -1 : 1);
  const r = front.rotate;
  const [width, height] = r % 180 ? [h, w] : [w, h];
  const left =
    front.x +
    (front.w - width) / 2 +
    (r === 90 ? -dy : r === 180 ? -dx : r === 270 ? dy : dx);
  const top =
    front.y +
    (front.h - height) / 2 +
    (r === 90 ? dx : r === 180 ? -dy : r === 270 ? -dx : dy);
  return { rect: [left, top, width, height], rotate: r, flip: front.flip };
}
export function addMark(scene: VisualScene): VisualScene {
  if (scene.zones.length >= 64) throw Error("Remove a layer first.");
  let id = "Selecta";
  for (let i = 1; scene.zones.some((z) => z.id === id); i++) id = "Selecta" + i;
  const front = parseLayout(scene).zones.find((z) => z.id === "tv-front");
  const mark = {
    id,
    content: "mark",
    ...(front
      ? screenRect(front, markRect(front.lw, front.lh))
      : { rect: markRect(...scene.size) }),
    overlay: true,
    inset: 0,
  };
  return { ...withLayers(scene, [mark]), cornerMark: false };
}

/** Give the legacy corner graphic handles without rewriting the saved layout. */
export function editableLayout(scene: VisualScene, markEnabled: boolean) {
  if (
    !markEnabled ||
    !usesCornerMark(scene) ||
    scene.zones.length >= 64 ||
    scene.zones.some((z) => z.id === "dmx")
  )
    return scene;
  return addMark(scene);
}

/** Keep using the global setting until the mark itself is edited or reordered. */
export function layoutAfterEdit(
  stored: VisualScene,
  editor: VisualScene,
  next: VisualScene,
): VisualScene {
  if (
    editor !== stored &&
    next.zones.at(-1) === editor.zones.at(-1) &&
    layersOf(next).length > 1
  )
    return { ...stored, zones: next.zones.slice(0, -1) };
  return usesCornerMark(editor) ? next : { ...next, cornerMark: false };
}

/** Move within the paint order, leaving reserved and retired zones in place. */
export function moveLayer(layout: VisualScene, layer: Surface, delta: number) {
  const layers = layersOf(layout);
  const next = layers[layers.indexOf(layer) + delta];
  if (!next || next === layer || !layers.includes(layer)) return layout;
  const zones = layout.zones.map((z) =>
    z === next ? layer : z === layer ? next : z,
  );
  return { ...layout, zones };
}

export function toUV([x, y, w, h]: number[], [width, height]: Size) {
  return [x / width, 1 - (y + h) / height, (x + w) / width, 1 - y / height];
}

export function pixels(zone: Surface, [width, height]: Size) {
  if (zone.rect) return zone.rect;
  const [u, v, right, top] = zone.uv!;
  return [
    u * width,
    (1 - top) * height,
    (right - u) * width,
    (top - v) * height,
  ];
}

function merge(zone: Surface, patch: Partial<Surface>) {
  const next = { ...zone, ...patch };
  if (Object.hasOwn(patch, "bypassed") || patch.content)
    delete next.sceneHidden;
  if (patch.rect) delete next.uv;
  if (patch.uv) delete next.rect;
  return next;
}

export function editZones(
  layout: VisualScene,
  ids: string[],
  patch: Partial<Surface> | ((zone: Surface) => Partial<Surface>),
): VisualScene {
  if (ids.includes("dmx")) throw Error("The black DMX strip is reserved.");
  const zones = layout.zones.map((z) =>
    ids.includes(z.id)
      ? merge(z, typeof patch === "function" ? patch(z) : patch)
      : z,
  );
  const parsed = parseLayout({ ...layout, zones });
  const dmx = parsed.zones.find((z) => z.id === "dmx");
  if (
    dmx &&
    parsed.zones.some(
      (z) =>
        z !== dmx &&
        z.x + z.w > dmx.x + 1e-7 &&
        z.x < dmx.x + dmx.w &&
        z.y + z.h > dmx.y &&
        z.y < dmx.y + dmx.h,
    )
  )
    throw Error("Keep surfaces clear of the black DMX strip.");
  return { ...layout, zones };
}

export function assignContent(
  layout: VisualScene,
  ids: string[],
  content: string,
  src?: string,
) {
  return editZones(layout, ids, (z) => ({
    content,
    src,
    ...(content === "text" && !String(z.text ?? "").trim()
      ? { text: z.id }
      : {}),
    ...(z.shape === "logo" ? { shape: undefined } : {}),
    ...(content !== "blank" && z.color === "transparent"
      ? { color: "#000000" }
      : {}),
  }));
}

// Clamp once for the whole selection so gaps don't collapse at the frame edges.
export function dragZones(
  layout: VisualScene,
  ids: string[],
  dx: number,
  dy: number,
  resize: boolean,
) {
  const reserved = layout.zones.find((z) => z.id === "dmx");
  const right = reserved ? pixels(reserved, layout.size)[0] : layout.size[0];
  const bottom = layout.size[1];
  for (const z of layout.zones) {
    if (!ids.includes(z.id)) continue;
    const [x, y, w, h] = pixels(z, layout.size);
    const min = Math.max(1, Number(z.inset ?? 6) * 4);
    dx = Math.max(resize ? min - w : -x, Math.min(dx, right - x - w));
    dy = Math.max(resize ? min - h : -y, Math.min(dy, bottom - y - h));
  }
  if (!dx && !dy) return layout;
  return editZones(layout, ids, (z) => {
    const [x, y, w, h] = pixels(z, layout.size);
    return { rect: resize ? [x, y, w + dx, h + dy] : [x + dx, y + dy, w, h] };
  });
}

// Unpack the rotated source into its logical viewing orientation. Scale tiny
// surfaces to Stage's minimum frame size without changing their aspect ratio.
export function isolate(
  layout: VisualScene,
  id: string,
): VisualScene | undefined {
  const { zones } = parseLayout(layout);
  const target = zones.find((z) => z.id === id);
  // A selection may outlive its layer or refer to a retired name plate.
  if (!target) return;
  const pair =
    target.content === "ring" && /^ring-[ab]$/.test(id)
      ? zones
          .filter((z) => z.content === "ring" && /^ring-[ab]$/.test(z.id))
          .sort((a, b) => a.part - b.part || a.id.localeCompare(b.id))
      : ringMedia(target, zones);
  const pieces = pair.length ? pair : [target];
  const width = pieces.reduce((x, z) => x + z.lw, 0);
  const height = Math.max(...pieces.map((z) => z.lh));
  const scale = Math.min(
    3840 / Math.max(width, height),
    Math.max(1, 64 / Math.min(width, height)),
  );
  const size: Size = [width, height].map((n) =>
    Math.max(64, Math.min(3840, Math.ceil(n * scale))),
  ) as Size;
  let left = 0;
  return {
    ...layout,
    size,
    cornerMark: false,
    zones: pieces.map((z) => {
      const rect = [left, 0, z.lw * scale, z.lh * scale];
      left += rect[2];
      return merge(
        layout.zones.find((raw) => raw.id === z.id && raw.content !== "badge")!,
        { rect, rotate: 0, inset: z.inset * scale },
      );
    }),
  };
}

export function snapDrag(
  layout: VisualScene,
  ids: string[],
  dx: number,
  dy: number,
  resize: boolean,
  tolerance: number,
) {
  const selected = new Set(ids);
  const moving = layout.zones
    .filter((z) => selected.has(z.id))
    .map((z) => pixels(z, layout.size));
  const others = layout.zones
    .filter((z) => !retired(layout, z) && !selected.has(z.id))
    .map((z) => pixels(z, layout.size));
  const guides: (number | undefined)[] = [];
  const delta = [dx, dy];
  if (moving.length && tolerance > 0)
    for (const axis of [0, 1]) {
      if (!delta[axis]) continue;
      const edges = (r: number[]) => [
        r[axis],
        r[axis] + r[axis + 2] / 2,
        r[axis] + r[axis + 2],
      ];
      const start = Math.min(...moving.map((r) => r[axis]));
      const end = Math.max(...moving.map((r) => r[axis] + r[axis + 2]));
      const points = resize
        ? moving.map((r) => r[axis] + r[axis + 2])
        : [start, (start + end) / 2, end];
      const targets = [
        ...edges([0, 0, ...layout.size]),
        ...others.flatMap(edges),
      ];
      let distance = Infinity;
      for (const target of targets)
        for (const point of points) {
          const offset = target - point - delta[axis];
          if (Math.abs(offset) <= tolerance && Math.abs(offset) < distance) {
            distance = Math.abs(offset);
            guides[axis] = target;
            if (axis === 0) dx = target - point;
            else dy = target - point;
          }
        }
    }
  const next = dragZones(layout, ids, dx, dy, resize);
  const first = next.zones.find((z) => selected.has(z.id));
  if (first) {
    const r = pixels(first, layout.size);
    const i = resize ? 2 : 0;
    if (Math.abs(r[i] - moving[0][i] - dx) > 1e-6) guides[0] = undefined;
    if (Math.abs(r[i + 1] - moving[0][i + 1] - dy) > 1e-6)
      guides[1] = undefined;
  }
  return { layout: next, guides };
}

export function duplicateLayers(layout: VisualScene, ids: string[]) {
  const originals = layout.zones.filter((z) => ids.includes(z.id));
  if (
    layout.zones.some((z) => z.id === "dmx") &&
    originals.some((z) => z.content !== "room-code")
  )
    throw Error("Duplicate layers in a full-screen layout.");
  if (!originals.length || originals.length + layout.zones.length > 64)
    throw Error("Select layers that fit within the 64-layer limit.");
  const used = new Set(layout.zones.map((z) => z.id));
  const clones = originals.map((z) => {
    const base = z.id.replace(/\d+$/, "").slice(0, 28) || "Layer";
    let n = 1;
    while (used.has(base + n)) n++;
    const id = base + n;
    used.add(id);
    return { ...structuredClone(z), id, overlay: true };
  });
  const copied = clones.map((z) => z.id);
  const offset = layout.size.map((size, axis) => {
    const rects = clones.map((z) => pixels(z, layout.size));
    const room = Math.min(...rects.map((r) => size - r[axis] - r[axis + 2]));
    return room >= 16
      ? 16
      : Math.min(...rects.map((r) => r[axis])) >= 16
        ? -16
        : 0;
  });
  const result = dragZones(
    withLayers(layout, clones),
    copied,
    offset[0],
    offset[1],
    false,
  );
  parseLayout(result);
  return { layout: result, ids: copied };
}
