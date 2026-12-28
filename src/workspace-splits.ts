import type { Side } from "./api";
import type { Layout } from "./layout";
import type { Split } from "./library-state";

// A slot names content owned by its feature. A split describes only spatial
// relationships, so reordering it cannot remap a controller or mutate a deck.
export type Axis = "x" | "y";
type Slot = string | number;
export type Branch<T extends Slot> = {
  key: string;
  axis: Axis;
  children: Array<T | Branch<T>>;
  weights?: number[];
};

export function split<T extends Slot>(
  key: string,
  axis: Axis,
  children: Array<T | Branch<T>>,
  weights?: number[],
): Branch<T> {
  return { key, axis, children, weights };
}

export function mapSplit<T extends Slot, R>(
  part: T | Branch<T>,
  item: (slot: T) => R,
  group: (node: Branch<T>, children: R[]) => R,
): R {
  if (typeof part !== "object") return item(part);
  return group(
    part,
    part.children.map((child) => mapSplit(child, item, group)),
  );
}

export function leaves<T extends Slot>(part: T | Branch<T>) {
  return mapSplit<T, T[]>(
    part,
    (item) => [item],
    (_, children) => children.flat(),
  );
}

// Mixers and pane grids use grid tracks. Bands with intrinsically sized
// children (title, deck stack, library, footer) use the same axes in flex.
export function bands(axis: Axis, weights: number[]) {
  const tracks = weights.map((w) => "minmax(0," + w + "fr)").join(" ");
  const full = "minmax(0,1fr)";
  return {
    gridTemplateColumns: axis === "x" ? tracks : full,
    gridTemplateRows: axis === "y" ? tracks : full,
  };
}

export function paneTree(mode: Split, col: number, row: number) {
  const pair = (key: string, a: 0 | 2, b: 1 | 3) =>
    split<Side>(key, "x", [a, b], [col, 1 - col]);
  if (mode === "quad")
    return split<Side>(
      "library",
      "y",
      [pair("top", 0, 1), pair("bottom", 2, 3)],
      [row, 1 - row],
    );
  if (mode === "splitX") return pair("library", 0, 1);
  if (mode === "splitY")
    return split<Side>("library", "y", [0, 1], [row, 1 - row]);
  return split<Side>("library", "y", [0], [1]);
}

export function stripTree(order: Side[], visible: boolean) {
  const center = order.length / 2;
  return split<Side | "monitor">(
    "strips",
    "x",
    visible
      ? [...order.slice(0, center), "monitor", ...order.slice(center)]
      : ["monitor"],
  );
}

export function libraryPlacement(
  wanted: string,
  wide: boolean,
  reviewing: boolean,
) {
  if (reviewing) return "below";
  if (wanted === "left" || wanted === "right") return wide ? wanted : "below";
  return wanted === "above" ? "above" : "below";
}
export type LibraryPlacement = ReturnType<typeof libraryPlacement>;
export type WorkspaceTile =
  | "header"
  | "footer"
  | "waves"
  | "wave-grip"
  | "mixer"
  | "library"
  | "library-grip"
  | Side;

function deckColumns(order: Side[], dock: Layout["mixerDock"]) {
  const left = split<WorkspaceTile>(
    "left",
    "y",
    order.filter((_, i) => !(i % 2)),
  );
  const right = split<WorkspaceTile>(
    "right",
    "y",
    order.filter((_, i) => i % 2),
  );
  const desk = split<WorkspaceTile>("desk", "x", [left, right]);
  desk.children.splice(
    dock === "left" ? 0 : dock === "right" ? 2 : 1,
    0,
    "mixer",
  );
  return desk;
}

export function deskTree(
  layout: Pick<Layout, "waveDock" | "footerDock" | "mixerDock">,
  order: Side[],
  waves: boolean,
  library: boolean,
  dock: LibraryPlacement,
) {
  const side = dock === "left" || dock === "right";
  const desk = deckColumns(order, layout.mixerDock);
  const performance = split<WorkspaceTile>("performance", "y", [desk]);
  if (waves) {
    const lanes: WorkspaceTile[] = library ? ["waves", "wave-grip"] : ["waves"];
    if (layout.waveDock === "below")
      performance.children.push(...lanes.reverse());
    else performance.children.unshift(...lanes);
  }
  const body = split<WorkspaceTile>("body", side && library ? "x" : "y", [
    performance,
  ]);
  if (library) {
    if (dock === "left" || dock === "above")
      body.children.unshift("library", "library-grip");
    else body.children.push("library-grip", "library");
  }
  return split<WorkspaceTile>(
    "workspace",
    "y",
    layout.footerDock === "top"
      ? ["header", "footer", body]
      : ["header", body, "footer"],
  );
}
