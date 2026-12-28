import { paces, usual, type Direction } from "../../src/shader/director.ts";
import { mutateLayouts, snapshot } from "../../src/visual-layout-store.ts";
import { isVisualClip, isVisualImage } from "../../src/visual-media.ts";
import {
  loadVenue,
  type Inventory,
  type Program,
  type VisualScene,
} from "../../src/visual-show.ts";
import { assetName, type Asset } from "./visual-assets.ts";
import { hasCapture } from "../../src/visual-capture.ts";
import { privateProgram } from "./visual-capture.ts";

export type BrowserVisuals = Inventory &
  Required<
    Pick<Inventory, "director" | "logo" | "library" | "savedLayouts">
  > & { limitFlashes: boolean };
type Command = Record<string, unknown>;
type WriteMedia = (name: string, blob?: Blob) => void;

export function emptyVisuals(): BrowserVisuals {
  return {
    shows: {},
    library: {},
    layouts: {},
    savedLayouts: { revision: 0, items: [] },
    media: [],
    logo: { src: null, on: true, size: 1, mark: true },
    director: { ...usual, uses: {} },
    limitFlashes: false,
  };
}

function record(value: unknown): value is Command {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function drafts(raw: unknown) {
  if (!record(raw)) throw Error("Missing visuals library.");
  const library = raw as BrowserVisuals["library"];
  const saved: BrowserVisuals["library"] = {};
  for (const venue of ["simple", "orbit"] as const) {
    if (!Object.hasOwn(library, venue)) continue;
    const draft = library[venue];
    if (!draft) throw Error("Missing draft.");
    const layout = snapshot(draft.draft, venue);
    // Missing files are allowed here so the DJ can relink them later.
    loadVenue(venue, { library, layouts: {}, media: [], shows: {} }, layout);
    saved[venue] = structuredClone(draft);
  }
  return saved;
}

function setDirector(before: Direction, request: Command) {
  const next = { ...before, uses: { ...before.uses } };
  const { every, uses, scene } = request;
  if (every !== undefined) {
    if (!paces.some((pace) => pace === every)) throw Error("Unknown pace.");
    next.every = every as number;
  }
  const id = /^[a-z0-9-]{1,40}$/;
  if (uses !== undefined) {
    if (!record(uses)) throw Error("Unknown visual.");
    for (const [key, on] of Object.entries(uses)) {
      if (!id.test(key) || typeof on !== "boolean")
        throw Error("Unknown visual.");
      next.uses[key] = on;
    }
  }
  if (scene !== undefined) {
    if (typeof scene !== "string" || !id.test(scene))
      throw Error("Unknown visual.");
    next.scene = scene;
    next.asked++;
  }
  return next;
}

function checkZone(zone: VisualScene["zones"][number], media: Set<string>) {
  const { content, src, mask } = zone;
  if (content === "chrome")
    throw Error("Replace the 3D logo before taking this layout in a browser.");
  if (
    mask &&
    (typeof mask !== "string" ||
      !media.has(mask) ||
      !/\.(png|webp|webm)$/.test(mask))
  )
    throw Error("Choose a local PNG, WebP or WebM mask.");
  const logo = content === "webcam" && zone.shape === "logo";
  if (content !== "clip" && content !== "image" && !logo) return;
  if (typeof src !== "string" || !media.has(src))
    throw Error("Relink missing local media before taking this layout.");
  if (!(content === "clip" ? isVisualClip(src, true) : isVisualImage(src)))
    throw Error("Choose the matching media type.");
}

function take(
  state: BrowserVisuals,
  request: Command,
  approved: boolean,
): Program {
  const { venue, expectedRevision, fadeMs } = request;
  if (venue !== "simple" && venue !== "orbit") throw Error("Unknown venue.");
  const revision = state.shows[venue]?.revision ?? 0;
  if (expectedRevision !== undefined && expectedRevision !== revision)
    throw Error("Program changed. Read visuals again.");
  if (!Number.isSafeInteger(revision + 1)) throw Error("Invalid revision.");
  if (
    typeof fadeMs !== "number" ||
    !Number.isInteger(fadeMs) ||
    fadeMs < 0 ||
    fadeMs > 0xffffffff
  )
    throw Error("Invalid transition time.");
  const layout = snapshot(request.layout, venue);
  if (hasCapture(layout) && !approved)
    throw Error("Preview your sources and press Take to show them.");
  const media = new Set(state.media);
  for (const zone of layout.zones) checkZone(zone, media);
  const next = { layout, revision: revision + 1, fadeMs };
  state.shows[venue] = { ...next, layout: privateProgram(layout) };
  return next;
}

function changeLogo(
  state: BrowserVisuals,
  request: Command,
  write: WriteMedia,
  file?: Asset,
) {
  const logo = { ...state.logo };
  if (request.remove || file) {
    if (logo.src) write(logo.src);
    logo.src = null;
  }
  if (file) {
    logo.src =
      "logo-" + crypto.randomUUID().replaceAll("-", "") + "." + file.extension;
    write(logo.src, file.blob);
  }
  for (const key of ["on", "mark"] as const) {
    const value = request[key];
    if (typeof value === "boolean") logo[key] = value;
  }
  const { size } = request;
  if (typeof size === "number" && Number.isFinite(size))
    logo.size = Math.min(1.3, Math.max(0.5, size));
  state.logo = logo;
  return logo;
}

function addAssets(state: BrowserVisuals, files: Asset[], write: WriteMedia) {
  const taken = new Set(state.media);
  if (state.logo.src) taken.add(state.logo.src);
  const names = files.map((asset) => {
    const name = assetName(asset, taken);
    taken.add(name);
    write(name, asset.blob);
    return name;
  });
  state.media = state.media.concat(names).sort();
  return names;
}

/** Called synchronously against the latest inventory inside one write transaction. */
export function editVisuals(
  state: BrowserVisuals,
  request: Command,
  write: WriteMedia,
  files: Asset[] = [],
  approved = false,
) {
  switch (request.action) {
    case "import":
      return addAssets(state, files, write);
    case "save":
      state.library = drafts(request.library);
      return null;
    case "take":
      return take(state, request, approved);
    case "layout":
      state.savedLayouts = mutateLayouts(
        state.savedLayouts,
        request,
        state.layouts,
      );
      return state.savedLayouts;
    case "logo":
      return changeLogo(state, request, write, files[0]);
    case "director":
      state.director = setDirector(state.director, request);
      return state.director;
    case "limit":
      if (typeof request.on === "boolean") state.limitFlashes = request.on;
      return state.limitFlashes;
    default:
      throw Error("Unknown visuals action.");
  }
}
