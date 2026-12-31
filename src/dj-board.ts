// The DJs on a Stage picture. A tile is painted once, between frames, and a
// frame only copies it. Tiles never move, pulse or stretch: one that changes
// fades out where it is before the new one fades in.
import { djLogo, type Logo } from "./dj-logo.ts";
import {
  cells,
  leaveMs,
  left,
  paintTile,
  type Cell,
  type StageDj,
} from "./dj-tile.ts";
import type { Ctx } from "./stage-canvas.ts";
import type { Zone } from "./stage-layout";

const most = 8;
const fadeMs = 450;

type Tile = Cell & { key: string; canvas: HTMLCanvasElement };
type Placed = Tile & { alpha: number };

class Board {
  used = 0;
  private tiles: Placed[] = [];
  private leaving: Placed[] = [];
  private last = 0;
  readonly w: number;
  readonly h: number;
  readonly scale: number;
  constructor(w: number, h: number, scale: number) {
    this.w = w;
    this.h = h;
    this.scale = scale;
  }

  /** Never called while a frame is drawn. */
  build() {
    // The mock-up's board is 893 x 486 in a 1080p picture.
    const u = Math.min(this.w / 893, this.h / 330);
    const places = cells(shown.length, this.w, this.h);
    const old = [...this.tiles, ...this.leaving];
    const tiles = shown.map((dj, i): Placed => {
      const cell = places[i];
      const logo = dj.logo ? ready.get(dj.logo) : undefined;
      const key = [
        dj.name,
        dj.color,
        logo ? dj.logo : "",
        ...Object.values(cell).map(Math.round),
      ].join("\n");
      const same = old.find((tile) => tile.key === key);
      if (same) return same;
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(cell.w * this.scale);
      canvas.height = Math.ceil(cell.h * this.scale);
      const ctx = canvas.getContext("2d")!;
      ctx.scale(canvas.width / cell.w, canvas.height / cell.h);
      paintTile(ctx, dj, logo, cell.w, cell.h, u);
      return { ...cell, key, canvas, alpha: 0 };
    });
    this.leaving = old.filter((tile) => !tiles.includes(tile) && tile.alpha);
    this.tiles = tiles;
  }

  draw(ctx: Ctx, t: number) {
    const step = Math.min(100, Math.max(0, t - this.last)) / fadeMs;
    this.last = this.used = t;
    let fading = false;
    for (const tile of this.leaving) {
      tile.alpha = Math.max(0, tile.alpha - step);
      if (tile.alpha) fading = true;
      this.copy(ctx, tile);
    }
    for (const tile of this.tiles) {
      if (!fading) tile.alpha = Math.min(1, tile.alpha + step);
      this.copy(ctx, tile);
    }
    ctx.globalAlpha = 1;
  }

  private copy(ctx: Ctx, { alpha, canvas, x, y, w, h }: Placed) {
    if (!alpha) return;
    ctx.globalAlpha = alpha;
    ctx.drawImage(canvas, x, y, w, h);
  }
}

// Every DJ layer of the same size shares a board, so a Take or a new visual
// keeps the tiles as they are.
const boards: Board[] = [];
const boardOf = new WeakMap<Zone, Board>();
let shown: StageDj[] = [];
const ready = new Map<string, Logo>();

function rebuild() {
  for (const board of boards) board.build();
}

function show(next: StageDj[]) {
  shown = next.slice(0, most);
  for (const { logo } of shown) {
    if (!logo || ready.has(logo)) continue;
    const load = () =>
      void djLogo(logo).then((found) => {
        if (!shown.some((dj) => dj.logo === logo) || ready.has(logo)) return;
        if (!found) return void setTimeout(load, 61000);
        ready.set(logo, found);
        rebuild();
      });
    load();
  }
  for (const ref of ready.keys())
    if (!shown.some((dj) => dj.logo === ref)) ready.delete(ref);
  rebuild();
}

let told = "[]";
let timer = 0;
/** Called for every report from the desk. */
export function stageDjsNow(next: StageDj[] = []) {
  const key = JSON.stringify(next);
  if (key === told) return;
  told = key;
  window.clearTimeout(timer);
  if (next.length && left(shown, next))
    timer = window.setTimeout(() => show(next), leaveMs);
  else show(next);
}

function boardFor(zone: Zone, w: number, h: number, scale: number, t: number) {
  const sharp = Math.max(0.25, Math.ceil(scale * 4) / 4);
  const last = boardOf.get(zone);
  if (
    last?.w === w &&
    last.h === h &&
    last.scale === sharp &&
    boards.includes(last)
  )
    return last;
  let board = boards.find((b) => b.w === w && b.h === h && b.scale === sharp);
  if (!board) {
    const fresh = (board = new Board(w, h, sharp));
    board.used = t;
    if (boards.length >= 6) {
      boards.sort((a, b) => b.used - a.used);
      boards.pop();
    }
    boards.push(board);
    setTimeout(() => fresh.build());
  }
  boardOf.set(zone, board);
  return board;
}

export function drawDjs(
  ctx: Ctx,
  zone: Zone,
  w: number,
  h: number,
  scale: number,
) {
  const t = performance.now();
  boardFor(zone, w, h, scale, t).draw(ctx, t);
}
