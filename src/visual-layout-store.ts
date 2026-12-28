import { parseLayout, type Zone } from "./stage-layout.ts";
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
  | { operation: "create"; name: string; layout: VisualScene }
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
    throw Error("Use a layout name of 1 to 64 characters.");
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
    throw Error("A layout already uses that name.");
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
  const strip = zones.at(-1);
  if (
    strip?.id !== "dmx" ||
    strip.content !== "blank" ||
    strip.color !== "#000000" ||
    strip.x !== 1712 ||
    strip.y !== 0 ||
    strip.w !== 208 ||
    strip.h !== 1080 ||
    zones.slice(0, -1).some((zone) => zone.x + zone.w > 1712.000001)
  )
    throw Error("Keep the Orbit DMX strip reserved.");
}

/** Recalling a copy changes the draft and layer selection together. */
export function recallLayout(item: SavedLayout, venue: Venue) {
  if (item.venue !== venue)
    throw Error("Choose a saved layout for this destination.");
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
    throw Error("Cannot read saved layouts.");
}

/** A damaged collection is never treated as an empty one on the next write. */
export function readLayouts(saved: SavedLayouts = noLayouts) {
  if (
    !saved ||
    !Number.isSafeInteger(saved.revision) ||
    saved.revision < 0 ||
    !Array.isArray(saved.items)
  )
    throw Error("Cannot read saved layouts.");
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
    throw Error("Saved layouts changed. Review the latest list.");
  if (venue !== "simple" && venue !== "orbit")
    throw Error("Choose a destination.");
  const next = revision + 1;
  if (operation === "create") {
    const entry = {
      id: "layout-" + next,
      name: layoutName(request.name, venue, items, layouts),
      venue,
      layout: snapshot(request.layout, venue),
    } satisfies SavedLayout;
    return { revision: next, items: [...items, entry] };
  }
  const previous = items.find((item) => item.id === id && item.venue === venue);
  if (!previous) throw Error("Choose a saved layout for this destination.");
  if (operation === "delete")
    return { revision: next, items: items.filter((item) => item !== previous) };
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
    revision: next,
    items: items.map((item) => (item === previous ? replacement : item)),
  };
}
