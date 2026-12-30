import type { Layout, Zone } from "./stage-layout.ts";
import profile from "./dmx-profile.json" with { type: "json" };
import { drawOverrides, validOverrides } from "./lighting-wire.ts";

// Orbit reads one row of grayscale video cells. The DJ controls, local desk
// and video encoder use the same patch. Cell numbers start at 1.
export const DMX_FRAME = profile.frame;
export const DMX_STRIP = profile.strip;
export const DMX_CELL_SIZE = profile.cellSize;
export const DMX_HEARTBEAT_MS = profile.heartbeat.intervalMs;
export const DMX_PALETTES = profile.palettes;
export type DmxState = typeof profile.defaults & { overrides?: string };
export type DmxControl = {
  key: Exclude<keyof typeof profile.defaults, "enabled">;
  label: string;
  cell: number;
  options?: readonly string[];
  // Selector levels sit in the centre of each bin to tolerate compression.
  // A gain has no selector table and carries its byte unchanged.
  levels?: readonly number[];
};

export const DMX_CONTROLS = profile.controls as readonly DmxControl[];
export const DEFAULT_DMX = Object.freeze(profile.defaults);
export const DMX_PROFILE = { ...profile, controls: DMX_CONTROLS };

function validDmx(value: unknown): value is DmxState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as DmxState;
  const extra = Object.hasOwn(state, "overrides");
  return (
    Object.keys(state).length === DMX_CONTROLS.length + 1 + Number(extra) &&
    (extra ? validOverrides(state.overrides) : state.overrides === undefined) &&
    Object.hasOwn(state, "enabled") &&
    typeof state.enabled === "boolean" &&
    DMX_CONTROLS.every(({ key, options }) => {
      const n = state[key];
      return (
        Object.hasOwn(state, key) &&
        Number.isInteger(n) &&
        n >= 0 &&
        n < (options?.length ?? 256)
      );
    })
  );
}

export function parseDmx(value: unknown): DmxState {
  if (!validDmx(value)) throw Error("Invalid DMX controls.");
  return { ...value };
}

export function hasDmxStrip(zones: readonly Zone[]) {
  const strip = zones.at(-1);
  return (
    strip?.id === "dmx" &&
    !strip.bypassed &&
    strip.content === "blank" &&
    strip.color === "#000000" &&
    strip.x === DMX_STRIP.x &&
    strip.y === DMX_STRIP.y &&
    strip.w === DMX_STRIP.w &&
    strip.h === DMX_STRIP.h &&
    zones.every(
      (z, i) => i === zones.length - 1 || z.x + z.w <= DMX_STRIP.x + 1e-6,
    )
  );
}

export function supportsDmx(layout: Pick<Layout, "w" | "h" | "zones">) {
  return (
    layout.w === DMX_FRAME.w &&
    layout.h === DMX_FRAME.h &&
    hasDmxStrip(layout.zones)
  );
}

/** Use a continuous clock in milliseconds, independent of playback and tempo. */
export function encodeDmx(state: DmxState, nowMs: number) {
  const cells = new Uint8Array(DMX_STRIP.w / DMX_CELL_SIZE);
  if (
    !validDmx(state) ||
    !state.enabled ||
    !Number.isFinite(nowMs) ||
    nowMs < 0
  )
    return cells;
  for (const { cell, level } of DMX_PROFILE.guards) cells[cell - 1] = level;
  const { cells: pair, intervalMs, low, high } = DMX_PROFILE.heartbeat;
  const tick = Math.floor(nowMs / intervalMs) % 2;
  cells[pair[tick] - 1] = low;
  cells[pair[1 - tick] - 1] = high;
  for (const { cell, key, levels } of DMX_PROFILE.controls)
    cells[cell - 1] = levels ? levels[state[key]] : state[key];
  return cells;
}

/** Paint last on a packed output. The encoder can resize its backing store
 * under load. Round shared edges so no cell ever bleeds into its neighbour. */
export function drawDmx(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  state: DmxState,
  nowMs: number,
  scaledOutput = false,
) {
  const { width, height } = ctx.canvas;
  if (width !== DMX_FRAME.w || height !== DMX_FRAME.h) {
    if (!scaledOutput || width < 640 || Math.abs(width * 9 - height * 16) > 12)
      return;
  }
  const edge = (i: number) =>
    Math.round(((DMX_STRIP.x + i * DMX_CELL_SIZE) * width) / DMX_FRAME.w);
  const top = Math.round((DMX_CELL_SIZE * height) / DMX_FRAME.h);
  const cells = encodeDmx(state, nowMs);
  ctx.save();
  ctx.resetTransform();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#000000";
  ctx.fillRect(edge(0), 0, width - edge(0), height);
  cells.forEach((level, i) => {
    if (!level) return;
    ctx.fillStyle = `rgb(${level},${level},${level})`;
    ctx.fillRect(edge(i), 0, edge(i + 1) - edge(i), top);
  });
  if (cells[0] && state.overrides)
    drawOverrides(ctx, state.overrides, cells, edge(0));
  ctx.restore();
}
