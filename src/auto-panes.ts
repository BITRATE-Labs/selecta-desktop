import type { Field } from "./crate-row";
import { columnWidth, rowHeight } from "./column-fit.ts";
import type { Split } from "./library-state";
import registry from "./settings-registry.json" with { type: "json" };

type Size = { width: number; height: number };
export type PaneUse = {
  /** Typed in, scrolled, clicked or dragged in the last seconds. */
  using: boolean;
  playing: boolean;
  loaded: boolean;
  /** When it was last used. */
  used: number;
};
/** The panes by position that were last chosen for each amount of space. */
export type Hand = Partial<Record<Split, number[]>>;
/** `space` is what fits. The DJ can have more or fewer panes `shown` in it. */
export type Fit = { space: Split; mode: Split; shown: number[] };

const sizes = { one: 1, splitX: 2, splitY: 2, quad: 4 };
const tracks = 15;

/** The playlists, the standard columns without scrolling sideways, and
 * enough tracks to choose from. */
export function leastPane(scale: number, dense: boolean): Size {
  const { fields } = registry["browse.columns"].default;
  const columns = (["title", ...fields] as Field[]).map((key) =>
    columnWidth(key, scale, {}),
  );
  return {
    // Playlists, position, column picker and scrollbar.
    width: columns.reduce((a, b) => a + b, (105 + 94) * scale),
    // Search and column names.
    height: tracks * rowHeight(dense, scale) + 60 * scale,
  };
}

/** Best pane to keep first. */
export function rankPanes(panes: PaneUse[]) {
  const facts = ["using", "playing", "loaded", "used"] as const;
  return panes
    .map((_, n) => n)
    .sort((a, b) => {
      const fact = facts.find((f) => panes[a][f] !== panes[b][f]);
      return fact ? Number(panes[b][fact]) - Number(panes[a][fact]) : a - b;
    });
}

export function placePanes(
  space: Split,
  shown: number[],
  size: Size,
  least: Size,
): Fit {
  const mode =
    shown.length === 1
      ? "one"
      : shown.length > 2
        ? "quad"
        : sizes[space] === 2
          ? space
          : size.width / least.width >= size.height / least.height
            ? "splitX"
            : "splitY";
  return { space, mode, shown: [...shown].sort() };
}

/** Panes only come and go with the space. Returns `was` while it is the same. */
export function autoPanes(
  size: Size,
  least: Size,
  panes: PaneUse[],
  was?: Fit,
  hand: Hand = {},
): Fit {
  // A second row or column needs a little more to come than to stay, so an
  // edge that is dragged back and forth changes nothing.
  const two = (key: keyof Size, had: boolean) =>
    size[key] >= 2 * least[key] * (had || !was ? 1 : 1.03);
  const wide = two("width", was?.space === "splitX" || was?.space === "quad");
  const tall = two("height", was?.space === "splitY" || was?.space === "quad");
  const space = wide ? (tall ? "quad" : "splitX") : tall ? "splitY" : "one";
  if (space === was?.space) return was;
  const chosen = hand[space];
  const first = (n: number) =>
    chosen && panes[n].using && was?.shown.includes(n)
      ? 2
      : Number((chosen ?? was?.shown)?.includes(n) ?? 0);
  const order = rankPanes(panes).sort((a, b) => first(b) - first(a));
  return placePanes(
    space,
    order.slice(0, chosen?.length ?? sizes[space]),
    size,
    least,
  );
}
