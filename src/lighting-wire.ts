import profile from "./dmx-profile.json" with { type: "json" };

// An optional bank of absolute overrides. The original row and the five
// rows below it keep their positions, including on a scaled video output.
const patch = profile.extension;
const columns = profile.strip.w / profile.cellSize;
export const channelCount = patch.channelsPerRow * patch.dataRows;
export const maxProfile = 4095;

// Only a profile number and channel values reach Stage. Two hex digits
// per channel distinguish a real zero from a released channel ("--").
export function validOverrides(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 3 + 2 * channelCount &&
    !value.startsWith("000") &&
    /^[0-9a-f]{3}(?:--|[0-9a-f]{2})*[0-9a-f]{2}$/.test(value)
  );
}

export function profileId(data: string) {
  return Number.parseInt(data.slice(0, 3), 16);
}

export function readChannel(data: string | undefined, channel: number) {
  const offset = 3 + 2 * (channel - 1);
  const pair = data?.slice(offset, offset + 2);
  return pair && pair !== "--" ? Number.parseInt(pair, 16) : undefined;
}

export function writeChannel(
  data: string | undefined,
  id: number,
  channel: number,
  value?: number,
) {
  if (
    !Number.isInteger(id) ||
    id < 1 ||
    id > maxProfile ||
    !Number.isInteger(channel) ||
    channel < 1 ||
    channel > channelCount ||
    (data !== undefined && (!validOverrides(data) || profileId(data) !== id)) ||
    (value !== undefined &&
      (!Number.isInteger(value) || value < 0 || value > 255))
  )
    throw Error("Invalid lighting channel.");
  const offset = 3 + 2 * (channel - 1);
  const text = (data ?? id.toString(16).padStart(3, "0")).padEnd(offset, "-");
  const pair = value === undefined ? "--" : value.toString(16).padStart(2, "0");
  const next = (text.slice(0, offset) + pair + text.slice(offset + 2)).replace(
    /-+$/,
    "",
  );
  return next.length === 3 ? undefined : next;
}

/** The receiver checks the ID, version, matching heartbeat and row guards.
 * A released control leaves the venue's own setting in effect. */
export function extensionPixels(data: string, first: Uint8Array) {
  const cells = new Uint8Array((patch.dataRows + 1) * columns);
  if (!validOverrides(data) || !first[0]) return cells;
  cells.set(patch.header);
  cells[2] = first[2];
  cells[3] = first[3];
  const id = profileId(data);
  for (let i = 0; i < 6; i++) cells[4 + i] = patch.digits[(id >> (2 * i)) & 3];
  for (let n = 0; n < channelCount; n++) {
    const value = readChannel(data, n + 1);
    if (value === undefined) continue;
    const row = Math.floor(n / patch.channelsPerRow);
    const start = (row + 1) * columns;
    const index = start + 2 * (n % patch.channelsPerRow);
    cells[index] = patch.present;
    cells[index + 1] = value;
    cells[start + columns - 1] = patch.rowChecks[row % 2];
  }
  return cells;
}

// A changed look costs one small texture update. Steady frames, including
// hundreds of faders, cost a single unfiltered draw and no pixel readback.
type Surface = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const textures = new WeakMap<
  Surface,
  {
    data: string;
    frames: Map<number, OffscreenCanvas>;
  }
>();
export function drawOverrides(
  ctx: Surface,
  data: string,
  first: Uint8Array,
  x: number,
) {
  let cache = textures.get(ctx);
  if (!cache || cache.data !== data) {
    cache = { data, frames: new Map() };
    textures.set(ctx, cache);
  }
  let image = cache.frames.get(first[2]);
  if (!image) {
    const cells = extensionPixels(data, first);
    image = new OffscreenCanvas(columns, patch.dataRows + 1);
    const paint = image.getContext("2d");
    if (!paint) return;
    const pixels = paint.createImageData(image.width, image.height);
    for (let i = 0; i < cells.length; i++) {
      pixels.data[4 * i] =
        pixels.data[4 * i + 1] =
        pixels.data[4 * i + 2] =
          cells[i];
      pixels.data[4 * i + 3] = 255;
    }
    paint.putImageData(pixels, 0, 0);
    cache.frames.set(first[2], image);
  }
  const size = (ctx.canvas.height * profile.cellSize) / profile.frame.h;
  const y = Math.round(size * patch.firstRow);
  const bottom = Math.round(size * (patch.firstRow + image.height));
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, x, y, ctx.canvas.width - x, bottom - y);
}
