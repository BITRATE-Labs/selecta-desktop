import type { Context } from "./wave-overlay";

/** Every mark that stands on one position of a waveform. The order is the
 * layer, lowest first. Widths are CSS pixels, "small" on the whole-track
 * view. Thin, bold and top are saved points in the DJ's own color: a solid
 * line with a head at the top edge. What Selecta found is a dashed corner
 * that stands on the bottom edge. The rules are in docs/Indicators.md. */
export const roles = {
  beat: { width: 1, ink: "#8fa6bf", shape: "line" },
  bar: { width: 2, ink: "#e4edf8", shape: "line" },
  bass: { width: 2, ink: "#64ffcd", shape: "foot" },
  phrase: { width: 1, ink: "#aee6f0", shape: "corner" },
  inside: { width: 1, ink: "#c6cede", shape: "corner" },
  end: { width: 2, ink: "#e2baff", shape: "corner" },
  drop: { width: 4, small: 3, ink: "#e2baff", shape: "corner" },
  thin: { width: 2, ink: "#f3f5ff", shape: "head" },
  bold: { width: 4, small: 3, ink: "#f3f5ff", shape: "head" },
  top: { width: 6, small: 4, ink: "#f3f5ff", shape: "head" },
  first: { width: 2, ink: "#78eade", shape: "cap" },
  // The first beat while nobody knows which one starts the bar.
  unsure: { width: 2, ink: "#ffd187", shape: "cap" },
  cue: { width: 2, ink: "#ffc354", shape: "tip" },
  loop: { width: 2, ink: "#ffd060", shape: "line" },
  back: { width: 2, ink: "#f5b66b", shape: "arrow" },
  next: { width: 2, ink: "#73ebd2", shape: "arrow" },
  guide: { width: 2, ink: "#40abff", shape: "line" },
  jump: { width: 2, ink: "#ffd176", shape: "line" },
  needle: { width: 2, ink: "#ffffff", shape: "line" },
} as const;
export type Role = keyof typeof roles;
const order = Object.keys(roles);
const isArrow = (role: Role) => roles[role].shape === "arrow";

/** Saved points by how much they matter. A flag never hides a mark that
 * matters more. */
const ranks = ["thin", "bold", "top"];
export const rank = (role: Role) => ranks.indexOf(role);
const saved = (role: Role) => rank(role) >= 0;

/** Keeps every mark apart from the music, light or dark. */
export const dark = "#070c14";
const bed = dark + "c0";

export type Mark = {
  at: number;
  role: Role;
  ink?: string;
  /** Found by counting beats, not placed. */
  faint?: boolean;
  /** Where a corner or an arrow points: 1 is later. */
  turn?: number;
  /** What a saved point carries at the top. A tag takes its place. */
  head?: "memory" | "pad";
};
/** Marks on the same pixel, lowest first, at a device pixel of the track. */
export type Stack = { column: number; marks: Mark[]; rank: number };
type Place = { w: number; h: number; scale: number; overview: boolean };

/** Whole device pixels, and never none. */
export function whole(width: number, scale: number) {
  return Math.max(1, Math.round(width * scale));
}

function widthOf(role: Role, scale: number, overview: boolean) {
  const { width, small = width }: { width: number; small?: number } =
    roles[role];
  return whole(overview ? small : width, scale);
}

/** Where a line on this column begins and ends, in device pixels. */
export function lineAt(
  column: number,
  role: Role,
  scale: number,
  overview = false,
) {
  const width = widthOf(role, scale, overview);
  const left = column - (width >> 1);
  return [left, left + width];
}

/** The same widths and colors for marks that are elements. */
export function markVars(scale: number) {
  const vars: Record<string, string> = {};
  for (const role of ["guide", "jump", "needle"] as const) {
    vars["--" + role] = roles[role].ink;
    vars["--" + role + "-width"] =
      whole(roles[role].width, scale) / scale + "px";
  }
  vars["--mark-edge"] = whole(1, scale) / scale + "px";
  return vars;
}

/** One device pixel cannot be told apart, so it counts as the same place.
 * Of two saved points there, the one that matters more stands for both. */
export function stackMarks(marks: Mark[], perFrame: number) {
  const stacks: Stack[] = [];
  const rows = marks.map((mark) => ({
    mark,
    column: Math.round(mark.at * perFrame),
  }));
  for (const { mark, column } of rows.sort((a, b) => a.column - b.column)) {
    const last = stacks.at(-1);
    if (!last || column - last.column > 1) {
      stacks.push({ column, marks: [mark], rank: -1 });
      continue;
    }
    const twin = last.marks.findIndex(
      (m) => m.role === mark.role || (saved(m.role) && saved(mark.role)),
    );
    if (twin < 0) last.marks.push(mark);
    else if (rank(last.marks[twin].role) <= rank(mark.role))
      last.marks[twin] = mark;
  }
  for (const stack of stacks) {
    stack.marks.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
    stack.rank = Math.max(...stack.marks.map((m) => rank(m.role)));
  }
  // What matters more is painted later, so a close neighbor never covers it.
  return stacks.sort((a, b) => a.rank - b.rank);
}

/** The rule for one place: the highest line keeps its width. Every lower one
 * keeps its own too, or grows until it shows an equal edge on both sides. A
 * needle above counts as well. An arrow uses the line it points out. */
export function stackEdges(
  { column, marks }: Pick<Stack, "column" | "marks">,
  scale: number,
  overview = false,
  needle = false,
) {
  const edge = whole(1, scale);
  const solid = marks.filter((m) => !isArrow(m.role));
  const shown = solid.some((m) => m.role !== "bass") ? solid : marks;
  const spans = new Map<Mark, [number, number]>();
  let inner = needle ? widthOf("needle", scale, overview) + 2 * edge : 0;
  let left = column - (inner >> 1);
  for (const mark of shown.toReversed()) {
    const own = widthOf(mark.role, scale, overview);
    if (!inner) {
      inner = own;
      left = column - (own >> 1);
    } else {
      const out = Math.max(edge, Math.ceil((own - inner) / 2));
      inner += 2 * out;
      left -= out;
    }
    spans.set(mark, [left, left + inner]);
    // The blue guide is an element with a dark edge of its own.
    if (mark.role === "guide") {
      inner += 2 * edge;
      left -= edge;
    }
  }
  return spans;
}

function topOf(role: Role, { h, overview }: Place) {
  const { shape } = roles[role];
  // An arrow's line leaves the top to the mark it points out. The top edge
  // belongs to saved points.
  return shape === "arrow"
    ? h * 0.2
    : shape === "foot"
      ? h - 14
      : shape === "corner"
        ? overview
          ? h / 2
          : Math.min(12, h / 4)
        : 0;
}

/** The arm along the bottom edge: left, top, width and height. */
function armOf({ role, turn }: Mark, [l, r]: number[], place: Place) {
  const { h, scale, overview } = place;
  const edge = role === "drop" || role === "end";
  const arm = whole(edge ? (overview ? 9 : 14) : overview ? 4 : 8, scale);
  const thick = whole(edge && !overview ? 4 : 2, scale) / scale;
  const x = turn === -1 ? l - arm : r;
  return [x / scale, h - thick, arm / scale, thick] as const;
}

type Laid = Stack & {
  spans: Map<Mark, [number, number]>;
  outer: [number, number];
};

function paintLines(ctx: Context, { spans }: Laid, place: Place) {
  const { h, scale } = place;
  const dash = whole(3, scale) / scale;
  for (const [mark, [l, r]] of [...spans].toReversed()) {
    const { role, ink, faint } = mark;
    const top = topOf(role, place);
    const x = l / scale,
      width = (r - l) / scale;
    ctx.fillStyle = ink ?? roles[role].ink;
    ctx.globalAlpha = faint ? 0.8 : 1;
    if (roles[role].shape !== "corner") {
      ctx.fillRect(x, top, width, h - top);
      continue;
    }
    for (let y = h - dash; y >= top; y -= 2 * dash)
      ctx.fillRect(x, y, width, dash);
    ctx.fillRect(...armOf(mark, [l, r], place));
  }
  ctx.globalAlpha = 1;
}

function triangle(ctx: Context, x: number, y: number, dx: number, dy: number) {
  // From the middle of the base to the tip, with half the base either side.
  const half = Math.abs(dx || dy) - 2;
  ctx.beginPath();
  ctx.moveTo(x - (dy && half), y - (dx && half));
  ctx.lineTo(x + (dy && half), y + (dx && half));
  ctx.lineTo(x + dx, y + dy);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

// A triangle is a memory cue and a square is a pad, like the tags beside
// them. The start cue points up from the bottom edge.
function paintHeads(
  ctx: Context,
  { marks, outer }: Laid,
  { h, scale, overview }: Place,
) {
  const size = overview ? 6 : 8;
  const x = (outer[0] + outer[1]) / 2 / scale;
  for (const { role, ink, head } of marks) {
    const { shape } = roles[role];
    ctx.fillStyle = ink ?? roles[role].ink;
    if (shape === "tip") triangle(ctx, x, h, 0, -size);
    else if (shape === "cap") {
      ctx.strokeRect(x - 5, 0, 10, 3);
      ctx.fillRect(x - 5, 0, 10, 3);
    } else if (head === "memory") triangle(ctx, x, 0, 0, size);
    else if (head === "pad") {
      const left = outer[0] / scale;
      ctx.strokeRect(left, 0, size + 1, size);
      ctx.fillRect(left, 0, size + 1, size);
    }
  }
}

function lay(
  stacks: Stack[],
  origin: number,
  { w, scale, overview }: Place,
  head?: number,
) {
  const laid: Laid[] = [];
  for (const stack of stacks) {
    const column = stack.column - origin;
    if (column < 0 || column > w * scale) continue;
    const spans = stackEdges(
      { column, marks: stack.marks },
      scale,
      overview,
      stack.column === head,
    );
    laid.push({ ...stack, column, spans, outer: [...spans.values()].at(-1)! });
  }
  return laid;
}

export function paintStacks(
  ctx: Context,
  stacks: Stack[],
  origin: number,
  place: Place,
  head?: number,
) {
  const { h, scale } = place;
  const edge = whole(1, scale) / scale;
  const laid = lay(stacks, origin, place, head);
  // Every dark edge lies under every line, so close neighbors stay whole.
  ctx.fillStyle = bed;
  for (const { spans, outer } of laid) {
    const top = Math.min(...[...spans.keys()].map((m) => topOf(m.role, place)));
    ctx.fillRect(
      outer[0] / scale - edge,
      top,
      (outer[1] - outer[0]) / scale + 2 * edge,
      h - top,
    );
    for (const [mark, span] of spans) {
      if (roles[mark.role].shape !== "corner") continue;
      const [x, y, arm, thick] = armOf(mark, span, place);
      ctx.fillRect(x - edge, y - edge, arm + 2 * edge, thick + edge);
    }
  }
  for (const stack of laid) paintLines(ctx, stack, place);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = dark;
  for (const stack of laid) paintHeads(ctx, stack, place);
}

/** Last of all, beside the line of the stop they point out. */
export function paintArrows(
  ctx: Context,
  stacks: Stack[],
  origin: number,
  place: Place,
) {
  const { h, scale, overview } = place;
  ctx.lineWidth = 2;
  ctx.strokeStyle = dark;
  for (const { marks, outer } of lay(
    stacks.filter((s) => s.marks.some((m) => isArrow(m.role))),
    origin,
    place,
  ))
    for (const { role, turn } of marks) {
      if (!isArrow(role)) continue;
      ctx.fillStyle = roles[role].ink;
      const x = turn! > 0 ? outer[1] / scale + 1 : outer[0] / scale - 1;
      triangle(
        ctx,
        x,
        overview ? h - 12 : h * 0.66,
        (overview ? 6 : 8) * turn!,
        0,
      );
    }
}
