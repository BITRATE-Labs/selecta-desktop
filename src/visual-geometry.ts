import { parseLayout } from "./stage-layout.ts";
import { ringMedia } from "./stage-live.ts";
import type { VisualScene } from "./visual-show";

type Surface = VisualScene["zones"][number];
type Size = VisualScene["size"];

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
export function isolate(layout: VisualScene, id: string): VisualScene {
  const { zones } = parseLayout(layout);
  const target = zones.find((z) => z.id === id)!;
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
    zones: pieces.map((z) => {
      const rect = [left, 0, z.lw * scale, z.lh * scale];
      left += rect[2];
      return merge(
        layout.zones.find((raw) => raw.id === z.id)!,
        { rect, rotate: 0, inset: z.inset * scale },
      );
    }),
  };
}
