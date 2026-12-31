import { useEffect } from "react";
import type { Song } from "./api";
import { columns, defaultFields, type Column } from "./layout";
import {
  qualities,
  type AudioQuality,
  dateFields,
  periods,
  type DateField,
  type Period,
} from "./audio-filter";
import { doubles } from "./demo-library";
import type { ColumnSizes, Sort } from "./crate";
import {
  keyMode,
  type KeyMode as RankingMode,
  type HistoryFilter,
} from "./discovery";
import type { Fit, Hand } from "./auto-panes";
import { displayKey } from "./music";
import type { KeyMode } from "./master-filters";
import { automaticField } from "./column-fit";
import { chosen, getSetting } from "./settings-store";
import { libraryBook as storage } from "./settings-values";
import { onProfileStorageFlush } from "./profile-storage";
import { localStorage } from "./window-storage";

export const splits = ["one", "splitX", "splitY", "quad"] as const;
export const paneIndices = [0, 1, 2, 3] as const;
export type Split = (typeof splits)[number];
/** `fit` lets the space decide. */
export type PaneLayout = Split | "fit";
export const splitNames = {
  one: "One pane",
  splitX: "Side by side",
  splitY: "Top and bottom",
  quad: "Four panes",
  fit: "Auto",
};
export const paneCount = { one: 1, splitX: 2, splitY: 2, quad: 4 };
const windowState = storage + ".state";

export type Shelf = {
  identity: number;
  source: string;
  search: string;
  key: string;
  followKey?: boolean;
  keyMode?: KeyMode;
  followTempo?: boolean;
  tempo: string;
  pct: string;
  selected: string;
  occurrence?: number;
  sort: Sort;
  /** Only once the DJ changed them. Everyone else follows the defaults. */
  columns?: { fields: Column[]; numbers: boolean };
  sideHidden: boolean;
  sideWidth: number;
  sizes: ColumnSizes;
  localOnly: boolean;
  gridReview?: boolean;
  discover?: boolean;
  setFilter?: HistoryFilter;
  recommendationScope?: string;
  rankingMode?: RankingMode;
  genre: string;
  energy: number;
  quality: AudioQuality;
  dateField: DateField;
  period: Period;
  /** Branches of the tree the DJ opened or closed. */
  folds: Record<string, boolean>;
  /** Saved by a new profile only: linked libraries start closed. */
  calm: boolean;
};
export const shown = (p: Shelf) =>
  p.columns ?? { fields: defaultFields, numbers: true };
export const clearBrowseFilters = {
  tempo: "",
  key: "",
  followKey: false,
  followTempo: false,
  localOnly: false,
  gridReview: false,
  genre: "",
  energy: 0,
  quality: "any",
  period: "any",
  dateField: "added",
} as const;

const empty = (identity: number): Shelf => ({
  identity,
  search: "",
  source: "all",
  ...clearBrowseFilters,
  pct: "6",
  selected: "",
  sort: { by: "title", desc: false },
  sideHidden: false,
  sideWidth: 0,
  sizes: {},
  folds: {},
  calm: false,
});
export type State = {
  mode: Split;
  active: number;
  panes: Shelf[];
  col: number;
  row: number;
  /** What Auto shows now, while it is on. */
  fit?: Fit;
  hand?: Hand;
};

function restoreFilters(d: Shelf, p: Shelf) {
  d.followKey = p.followKey === true;
  d.followTempo = p.followTempo === true;
  d.keyMode = p.keyMode === 1 || p.keyMode === 2 ? p.keyMode : 0;
  d.localOnly = p.localOnly === true;
  d.gridReview = p.gridReview === true;
  d.discover = p.discover === true;
  d.rankingMode = keyMode(p.rankingMode);
  d.recommendationScope =
    typeof p.recommendationScope === "string" ? p.recommendationScope : "";
  if (typeof d.genre !== "string") d.genre = "";
  if (![0, 1, 2, 3, 4, 5].includes(d.energy)) d.energy = 0;
  if (!Object.hasOwn(qualities, d.quality)) d.quality = "any";
  if (!Object.hasOwn(dateFields, d.dateField)) d.dateField = "added";
  if (!Object.hasOwn(periods, d.period)) d.period = "any";
}

function restorePane(p: Shelf, identity: number) {
  const d = { ...empty(identity), ...p, identity };
  delete (d as { fields?: unknown }).fields;
  delete (d as { numbers?: unknown }).numbers;
  d.columns = getSetting(
    "browse.columns",
    String(identity),
  ) as Shelf["columns"];
  const fittedSort =
    !chosen("browse.columns@" + identity) && automaticField(p.sort.by);
  if (
    !fittedSort &&
    ![...shown(d).fields, "order", "title"].includes(p.sort.by)
  )
    d.sort = { by: "order", desc: false };
  d.sideHidden = getSetting("browse.sideHidden", String(identity));
  d.pct = getSetting("browse.pct", String(identity));

  restoreFilters(d, p);
  d.calm = p.calm === true;
  d.folds = Object.fromEntries(
    Object.entries(p.folds ?? {}).filter(([, on]) => typeof on === "boolean"),
  );
  d.sizes = {};
  for (const field of ["title" as const, ...columns]) {
    const size = p.sizes?.[field];
    if (typeof size === "number" && size >= 36 && size <= 1600)
      d.sizes[field] = size;
  }
  return [d.search, d.tempo, d.pct, d.source, d.key, d.selected].every(
    (x) => typeof x === "string",
  ) && Number.isFinite(d.sideWidth)
    ? d
    : empty(identity);
}

const validPanes = (v: unknown) =>
  Array.isArray(v) &&
  v.length > 0 &&
  new Set(v).size === v.length &&
  v.every((n) => paneIndices.includes(n));
function restoreAuto({ fit, hand }: State): Pick<State, "fit" | "hand"> {
  return {
    fit:
      fit &&
      splits.includes(fit.space) &&
      splits.includes(fit.mode) &&
      validPanes(fit.shown)
        ? fit
        : undefined,
    hand: Object.fromEntries(
      Object.entries(hand ?? {}).filter(
        ([space, panes]) =>
          splits.some((s) => s === space) && validPanes(panes),
      ),
    ),
  };
}

export function read(): State {
  const layout = getSetting("browse.split") as PaneLayout;
  const fresh: State = {
    mode: layout === "fit" ? "splitX" : layout,
    active: 0,
    panes: paneIndices.map((i) =>
      i === 1
        ? { ...empty(i), source: doubles, sort: { by: "order", desc: false } }
        : empty(i),
    ),
    col: 0.5,
    row: 0.5,
  };
  try {
    const legacy = localStorage.getItem(storage);
    if (legacy === null) {
      for (const pane of fresh.panes) pane.calm = true;
      return fresh;
    }
    const current = localStorage.getItem(windowState);
    const v = JSON.parse(current ?? legacy) as State;
    if (
      !Array.isArray(v.panes) ||
      v.panes.length !== 4 ||
      !Number.isInteger(v.active) ||
      v.active < 0 ||
      v.active >= 4 ||
      !(v.col >= 0.2 && v.col <= 0.8 && v.row >= 0.2 && v.row <= 0.8)
    )
      return fresh;
    const identities =
      current &&
      v.panes
        .map((p) => p.identity)
        .sort()
        .join(",") === "0,1,2,3";

    const panes = v.panes.map((p, i) =>
      restorePane(p, identities ? p.identity : i),
    );
    return { ...v, ...restoreAuto(v), mode: fresh.mode, panes };
  } catch {
    return fresh;
  }
}

export function useSavePanes(state: State) {
  useEffect(() => {
    const persist = (required: boolean) => {
      try {
        // A role can identify a different person in the next room.
        const panes = state.panes.map((pane) => ({
          ...pane,
          folds: Object.fromEntries(
            Object.entries(pane.folds).filter(([k]) => !k.includes("room-dj:")),
          ),
          ...(pane.source.startsWith("room:") || pane.source === "hidden"
            ? { source: "all", selected: "", occurrence: undefined }
            : {}),
        }));
        // Preserve the pre-tracking book for a downgrade. Its presence also
        // distinguishes an existing library from a brand new one.
        if (localStorage.getItem(storage) === null)
          localStorage.setItem(storage, JSON.stringify({ ...state, panes }));
        localStorage.setItem(
          windowState,
          JSON.stringify({
            col: state.col,
            row: state.row,
            active: state.active,
            fit: state.fit,
            hand: state.hand,
            panes: panes.map((p) => ({
              ...p,
              columns: undefined,
              sideHidden: undefined,
              pct: undefined,
            })),
          }),
        );
      } catch (error) {
        if (required) throw error;
        /* Browsing remains available in memory. */
      }
    };
    const save = () => persist(false);
    const id = setTimeout(save, 90);
    const unregister = onProfileStorageFlush(() => {
      persist(true);
      clearTimeout(id);
    });
    window.addEventListener("pagehide", save);
    return () => {
      unregister();
      clearTimeout(id);
      window.removeEventListener("pagehide", save);
    };
  }, [state]);
}
export const hasTempo = (tempo: string) =>
  Number(tempo) >= 30 && Number(tempo) <= 360;
export const percent = (value: string) =>
  value !== "" && Number(value) >= 0 && Number(value) <= 100
    ? String(Number(value))
    : "6";
export const keysIn = (songs: Song[], camelot: boolean) =>
  Array.from(
    new Set(
      [...new Set(songs.map((t) => t.key))]
        .map((k) => displayKey(k, camelot))
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

export function describePane(pane: Shelf, name: string) {
  return [
    name,
    pane.search,
    pane.followKey ? "Master key" : pane.key,
    pane.followTempo ? "Master BPM" : pane.tempo && pane.tempo + " BPM",
    pane.localOnly && "Local",
    pane.gridReview && "Needs grid review",
    pane.period !== "any" &&
      dateFields[pane.dateField] + " · " + periods[pane.period],
    pane.quality !== "any" && qualities[pane.quality],
  ]
    .filter(Boolean)
    .join(" · ");
}
