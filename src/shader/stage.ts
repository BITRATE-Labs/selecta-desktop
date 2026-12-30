// Shader scenes on the Stage page: one set of ears, one director, and one show
// per scene and size, drawn once per picture however many screens use it.
import type { Music } from "../stage-music";
import { director, fixed, usual, type Direction, type Plan } from "./director";
import type { SceneMix } from "./scene-mix";
import {
  capable,
  contextAge,
  isReady,
  prepare,
  setMark,
  markNow,
  type Picture,
} from "./engine";
import { yawAt, type Pose } from "./logo";
import { readMark, type Mark } from "./mark";
import { enabled, scenes } from "./scenes";
import { Show } from "./show";
import { prepareMixer, warmTransition } from "./compositor";
import { warmScenes } from "./warmup";
import { listener, type Feed, type Sound } from "./signals";

const ears = listener();
// Web previews can share a page with Program. Keep each layout's timing and
// filter choices private while all its screens share one decision per frame.
const page = {};
const directors = new WeakMap<
  object,
  { direct: ReturnType<typeof director>; at?: number; plan?: Plan }
>();
let feed: Feed | undefined,
  plan: Plan | undefined,
  heard = NaN;
type Slot = { show: Show; id: string; used: number; scope?: object };
const shows = new Set<Slot>();

/** A private preview and a live picture can share a GPU, never feedback textures. */
export function releaseShaders(scope: object) {
  directors.delete(scope);
  for (const slot of shows)
    if (slot.scope === scope) {
      slot.show.dispose();
      shows.delete(slot);
    }
}

export const hear = (sound: Sound, t: number) => ears.hear(sound, t);

/** What a page shows and would choose next, for the others to follow. */
export type OnScreen = { scene: string; next?: string };
let direction = usual,
  ids = enabled(),
  leads: OnScreen | undefined,
  follows = 0;
/** What Visuals asks of the Director. A preview does what the page in OBS does,
 * as long as there is one: `leader` is what that page shows. */
export function steer(to: Direction, leader?: OnScreen) {
  if (JSON.stringify(to) !== JSON.stringify(direction)) {
    direction = to;
    ids = enabled(to.uses);
  }
  if (leader && leader.scene !== leads?.scene) follows++;
  leads = leader;
}
export function onScreen(): OnScreen | undefined {
  if (!plan) return;
  const { scene, from, opens, next } = plan;
  if (leads) return leads;
  return opens ? { scene: from!, next: scene } : { scene, next };
}

const pose: Pose = { yaw: 0, size: 1 };
let wears = true,
  worn = "",
  fault: string | undefined;
/** The logo Visuals asks for. Until it is read, the last one stays. */
export function wearLogo(
  src: string | null,
  on: boolean,
  size: number,
  load = (name: string) => readMark("image/" + encodeURIComponent(name)),
) {
  wears = on;
  pose.size = size;
  if (worn === (src ?? "")) return;
  const file = (worn = src ?? "");
  const take = (mark?: Mark, words?: string) => {
    if (worn !== file) return;
    setMark(mark);
    fault = words;
  };
  fault = undefined;
  if (!file) take();
  else
    load(file).then(
      (mark) => take(mark),
      (e) => take(undefined, e instanceof Error ? e.message : String(e)),
    );
}
export const logoFault = () => fault;
export function userLogo() {
  const mark = markNow();
  return worn && mark ? { mark, size: pose.size } : undefined;
}

/** A scene that was renamed or removed is picked by the director instead. */
const known = (id: string) => (Object.hasOwn(scenes, id) ? id : "auto");

const asked = new Map<string, Promise<void>>();
let askedAge = -1,
  nextAt = 0;
let mixer: Promise<void> | undefined;
let preparing = 0;
/** A lost GPU context takes every program with it, so ask again. */
function afresh() {
  if (askedAge === contextAge()) return;
  askedAge = contextAge();
  asked.clear();
  nextAt = performance.now() + 1250;
  mixer = undefined;
}
/** Set up the common passes before admitting any new scene to the Director. */
function ask(id: string) {
  afresh();
  const existing = asked.get(id);
  if (existing) return existing;
  const age = askedAge;
  preparing++;
  const work = (mixer ??= prepareMixer(false))
    .then(() => {
      if (age === contextAge()) return prepare(scenes[id]);
    })
    .catch((error) => {
      // A scene that does not compile here must not stop the show.
      console.error(error);
    })
    .finally(() => {
      preparing--;
    });
  asked.set(id, work);
  return work;
}
/** What the director wants first, and all it may want. */
const wanted = () =>
  [
    ...[leads?.scene, direction.scene].filter((id) => !!id && id in scenes),
    ...ids,
  ] as string[];
// A visible automatic show earns its next choice gradually. Never fill the
// whole catalogue when a layout is merely loaded or has already gone away.
function askNext() {
  afresh();
  if (preparing) return;
  const first = leads?.scene ?? direction.scene;
  if (first && Object.hasOwn(scenes, first) && !asked.has(first)) {
    void ask(first);
    return;
  }
  const now = performance.now();
  if (now < nextAt) return;
  nextAt = now + 1250;
  if (asked.size > 1 && warmTransition()) return;
  const id = wanted().find((id) => !asked.has(id));
  if (id) void ask(id);
}

export async function checkShaders(
  names: Set<string>,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
) {
  signal.throwIfAborted();
  if (!capable()) return;
  const all = new Set(
    Array.from(names, (name) => {
      const id = known(name);
      return id === "auto" ? wanted()[0] : id;
    }),
  );
  const cold = [...all].filter((id) => !isReady(scenes[id]));
  await warmScenes(cold, signal, ask, progress);
}

let standing = false;
/** Shaders were asked for, but this machine has no graphics card free. */
export const standingIn = () => standing;

/** Whether a drop is due so soon that Limit flashing should save up for it. */
export const saveUp = (t: number) => heard === t && feed!.signal.due < 4;

function listen(t: number, music: Music) {
  if (heard !== t || !feed) {
    feed = ears.frame(t, music, direction.division);
    pose.yaw = yawAt(feed.signal.turned);
    plan = undefined;
    heard = t;
    for (const old of shows)
      if (t - old.used > 5000) {
        old.show.dispose();
        shows.delete(old);
      }
  }
  return feed;
}

function sceneReady(id: string, feed: Feed, scope = page, choices?: SceneMix) {
  if (id === "auto") {
    askNext();
    const ready = (id: string) => isReady(scenes[id]);
    let view = directors.get(scope);
    if (!view) {
      view = { direct: director() };
      directors.set(scope, view);
    }
    if (view.at !== heard) {
      view.at = heard;
      view.plan = view.direct(
        feed.signal,
        ids.filter(ready),
        {
          every: leads ? 0 : direction.every,
          scene: leads ? leads.scene : direction.scene,
          asked: direction.asked * 1000 + follows,
        },
        Object.keys(scenes).filter(ready),
        choices,
      );
    }
    plan = view.plan;
    return !!plan;
  }
  if (isReady(scenes[id])) return true;
  void ask(id);
  return false;
}

// Screens at different intensities need a picture each. A slider on the move
// takes its own along: the nearest one that nobody has drawn yet.
function regular(
  id: string,
  w: number,
  h: number,
  t: number,
  intensity: number,
  scope?: object,
) {
  let nearest: Slot | undefined;
  let distance = Infinity;
  for (const slot of shows) {
    if (slot.scope !== scope) continue;
    if (slot.id !== id || slot.show.w !== w || slot.show.h !== h) continue;
    const off = Math.abs(slot.show.intensity - intensity);
    if (!off) return slot;
    if (slot.used !== t && (!nearest || off < distance)) {
      nearest = slot;
      distance = off;
    }
  }
  return nearest;
}

// Orbit's ring is far too long for a picture of its own. It wears a band of
// the one the big screens show, without the logo.
function band(id: string, t: number, scope?: object) {
  let slot: Slot | undefined;
  for (const other of shows.values())
    if (
      other.scope === scope &&
      other.id === id &&
      t - other.used < 100 &&
      other.show.w < other.show.h * 2.5 &&
      other.show.w > other.show.h
    )
      slot = other;
  return slot;
}

function screen(
  id: string,
  w: number,
  h: number,
  t: number,
  intensity: number,
  ring: boolean,
  scope?: object,
) {
  let slot = ring ? band(id, t, scope) : regular(id, w, h, t, intensity, scope);
  if (ring && !slot) {
    w = Math.round(w / 2);
    h = Math.round((w * 9) / 16);
    slot = [...shows.values()].find(
      (s) =>
        s.scope === scope && s.id === id && s.show.w === w && s.show.h === h,
    );
  }
  if (!slot)
    shows.add((slot = { show: new Show(scenes, w, h), id, used: t, scope }));
  slot.used = t;
  slot.show.intensity = intensity;
  return slot.show;
}

/** The scene at time t, or undefined when this machine cannot draw it now. */
export function shaderPicture(
  name: string,
  w: number,
  h: number,
  t: number,
  music: Music,
  intensity = 1,
  scope?: object,
  choices?: SceneMix,
  logo = wears,
): Picture | undefined {
  standing = !capable();
  if (standing) return;
  const id = known(name);
  const current = listen(t, music);
  if (!sceneReady(id, current, scope, choices)) return;
  w = Math.round(w);
  h = Math.round(h);
  const ring = w > h * 6;
  const show = screen(id, w, h, t, intensity, ring, scope);
  return show.render(
    t,
    current,
    id === "auto" ? plan! : fixed(id),
    logo && !ring ? pose : undefined,
  )
    ? show.present(!ring && logo)
    : undefined;
}
