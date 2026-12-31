import { parseLayout, type Zone } from "./stage-layout.ts";
import first from "./stage-scenes.json" with { type: "json" };
import simple from "./stage-simple.json" with { type: "json" };
import orbit from "./stage-orbit.json" with { type: "json" };
import { withLayers } from "./visual-geometry.ts";
import { hasDmxStrip } from "./dmx.ts";
import {
  sceneTargets,
  type Inventory,
  type SavedLayout,
  type SavedLayouts,
  type Venue,
  type VisualScene,
} from "./visual-show.ts";

export type { SavedLayout, SavedLayouts } from "./visual-show.ts";

export type LayoutEdit =
  | { operation: "create"; name: string; layout: VisualScene; at?: number }
  | { operation: "move"; id: string; at: number }
  | { operation: "rename"; id: string; name: string }
  | { operation: "update"; id: string; layout: VisualScene }
  | { operation: "delete"; id: string };

export const noLayouts: SavedLayouts = { revision: 0, items: [] };

function layoutName(
  value: unknown,
  venue: Venue,
  items: SavedLayout[],
  files: Inventory["layouts"],
  except?: string,
) {
  const name =
    typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  if (!name || /\p{Cc}/u.test(name) || [...name].length > 64)
    throw Error("Use a scene name of 1 to 64 characters.");
  const key = name.toLowerCase();
  if (
    ["full frame", "simple", "orbit"].includes(key) ||
    Object.hasOwn(files, key) ||
    items.some(
      (item) =>
        item.id !== except &&
        item.venue === venue &&
        item.name.toLowerCase() === key,
    )
  )
    throw Error("A scene already uses that name.");
  return name;
}

function checkedScene(raw: unknown, venue: Venue) {
  const { w, h, zones } = parseLayout(raw);
  const scene = raw as VisualScene;
  if (
    !scene.size ||
    (venue === "simple" ? w !== 1280 || h !== 720 : w !== 1920 || h !== 1080)
  )
    throw Error("Layout does not fit this output.");
  if (venue === "orbit") assertOrbitStrip(zones);
  return scene;
}

export function snapshot(raw: unknown, venue: Venue) {
  return structuredClone(checkedScene(raw, venue));
}

export function assertOrbitStrip(zones: Zone[]) {
  if (!hasDmxStrip(zones)) throw Error("Keep the Orbit DMX strip reserved.");
}

/** Recalling a copy changes the draft and layer selection together. */
export function recallLayout(item: SavedLayout, venue: Venue) {
  if (item.venue !== venue) throw Error("Choose a scene of this destination.");
  const draft = snapshot(item.layout, venue);
  return { draft, selected: sceneTargets(draft) };
}

function checkEntry(
  item: SavedLayout,
  revision: number,
  ids: ReadonlySet<string>,
) {
  const serial =
    typeof item?.id === "string" && /^layout-([1-9]\d*)$/.exec(item.id)?.[1];
  if (
    !serial ||
    Number(serial) > revision ||
    ids.has(item.id) ||
    typeof item.name !== "string" ||
    !item.name.trim() ||
    (item.venue !== "simple" && item.venue !== "orbit")
  )
    throw Error("Cannot read the scenes.");
}

/** What a new profile starts with. From then on they are scenes like any other:
 * renaming or deleting one is final. The desk does the same, from the same file
 * (src-tauri/src/desk/visuals/layouts.rs). */
export function withFirstScenes(saved: SavedLayouts = noLayouts): SavedLayouts {
  if (saved.started) return saved;
  let { revision } = saved;
  const items = saved.items.slice();
  for (const { venue, name, zones } of first) {
    if (items.some((s) => s.venue === venue && sameName(s.name, name)))
      continue;
    const base: unknown = venue === "simple" ? simple : orbit;
    items.push({
      id: "layout-" + ++revision,
      venue: venue as Venue,
      name,
      layout: withLayers(base as VisualScene, zones),
    });
  }
  return { revision, items, started: true };
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "Main 2" for a copy of "Main", or the first number that is free. */
export function freeName(name: string, taken: string[]) {
  const stem = name.replace(/ \d+$/, "").slice(0, 58);
  for (let n = 2; ; n++)
    if (!taken.some((other) => sameName(other, stem + " " + n)))
      return stem + " " + n;
}

/** A damaged collection is never treated as an empty one on the next write. */
export function readLayouts(saved: SavedLayouts = noLayouts) {
  if (
    !saved ||
    !Number.isSafeInteger(saved.revision) ||
    saved.revision < 0 ||
    !Array.isArray(saved.items)
  )
    throw Error("Cannot read the scenes.");
  const ids = new Set<string>();
  for (const item of saved.items) {
    checkEntry(item, saved.revision, ids);
    ids.add(item.id);
    checkedScene(item.layout, item.venue);
  }
  return saved;
}

/** Run against the latest list inside the browser's read/write transaction.
 * A name is a private label, never a filename or part of the published scene. */
export function mutateLayouts(
  current: SavedLayouts | undefined,
  request: Record<string, unknown>,
  layouts: Inventory["layouts"] = {},
): SavedLayouts {
  const { revision, items } = readLayouts(current);
  const { venue, operation, id } = request;
  if (!Number.isSafeInteger(revision + 1))
    throw Error("Invalid layout revision.");
  if (request.expectedRevision !== revision)
    throw Error("The scenes changed. Try again.");
  if (venue !== "simple" && venue !== "orbit")
    throw Error("Choose a destination.");
  const next = revision + 1;
  // Each destination has its own order inside the one list.
  const place = (list: SavedLayout[], item: SavedLayout) => {
    const own = list.filter((other) => other.venue === venue);
    const before = own[Number(request.at ?? own.length)];
    const index = before ? list.indexOf(before) : list.length;
    return {
      ...current,
      revision: next,
      items: list.toSpliced(index, 0, item),
    };
  };
  if (operation === "create") {
    const entry = {
      id: "layout-" + next,
      name: layoutName(request.name, venue, items, layouts),
      venue,
      layout: snapshot(request.layout, venue),
    } satisfies SavedLayout;
    return place(items, entry);
  }
  const previous = items.find((item) => item.id === id && item.venue === venue);
  if (!previous) throw Error("Choose a scene of this destination.");
  const others = items.filter((item) => item !== previous);
  if (operation === "delete")
    return { ...current, revision: next, items: others };
  if (operation === "move") return place(others, previous);
  if (operation !== "rename" && operation !== "update")
    throw Error("Unknown layout operation.");
  const replacement =
    operation === "rename"
      ? {
          ...previous,
          name: layoutName(request.name, venue, items, layouts, previous.id),
        }
      : { ...previous, layout: snapshot(request.layout, venue) };
  return {
    ...current,
    revision: next,
    items: items.map((item) => (item === previous ? replacement : item)),
  };
}
