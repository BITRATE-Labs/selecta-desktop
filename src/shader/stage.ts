// Shader scenes on the Stage page: one set of ears, one director, and one show
// per scene and size, drawn once per picture however many screens use it.
import type { Music } from "../stage-music";
import { director, fixed, usual, type Direction, type Plan } from "./director";
import {
  capable,
  contextAge,
  isReady,
  prepare,
  setMark,
  type Picture,
} from "./engine";
import { yawAt, type Pose } from "./logo";
import { readMark, type Mark } from "./mark";
import { enabled, scenes } from "./scenes";
import { Show, prepareMixer } from "./show";
import { listener, type Feed, type Sound } from "./signals";

const ears = listener(),
  direct = director();
let feed: Feed | undefined,
  plan: Plan | undefined,
  heard = NaN;
type Slot = { show: Show; id: string; used: number };
const shows = new Set<Slot>();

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
export function wearLogo(src: string | null, on: boolean, size: number) {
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
    readMark("image/" + encodeURIComponent(file)).then(
      (mark) => take(mark),
      (e) => take(undefined, e instanceof Error ? e.message : String(e)),
    );
}
export const logoFault = () => fault;

/** A scene that was renamed or removed is picked by the director instead. */
const known = (id: string) => (Object.hasOwn(scenes, id) ? id : "auto");

const asked = new Map<string, Promise<void>>();
let askedAge = -1,
  asking = false;
/** A lost GPU context takes every program with it, so ask again. */
function afresh() {
  if (askedAge === contextAge()) return;
  askedAge = contextAge();
  asked.clear();
}
/** Compiles a scene once, and drops one that is broken here. */
function ask(id: string) {
  afresh();
  let work = asked.get(id);
  if (!work)
    asked.set(
      id,
      (work = prepare(scenes[id]).catch((e) => {
        // A scene that does not compile here must not stop the show.
        console.error(e);
      })),
    );
  return work;
}
/** What the director wants first, and all it may want. */
const wanted = () =>
  [
    ...[leads?.scene, direction.scene].filter((id) => !!id && id in scenes),
    ...ids,
  ] as string[];
/** One at a time so the page stays smooth. */
async function askAll() {
  afresh();
  const next = () => wanted().find((id) => !asked.has(id));
  if (asking || !next()) return;
  asking = true;
  try {
    await prepareMixer();
    for (let id; (id = next());) await ask(id);
  } finally {
    asking = false;
  }
}

/**
 * Compiles a scene before it goes live. After ten seconds the show goes on
 * without it: the drawn show stands in until the scene is ready.
 */
export async function checkShader(id: string) {
  if (!capable()) return;
  id = known(id);
  let first = ask(id === "auto" ? wanted()[0] : id);
  if (id === "auto") void askAll();
  else first = Promise.all([first, prepareMixer()]).then(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    first,
    new Promise((done) => (timer = setTimeout(done, 10000))),
  ]);
  clearTimeout(timer);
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

function sceneReady(id: string, feed: Feed) {
  if (id === "auto") {
    void askAll();
    const ready = (id: string) => isReady(scenes[id]);
    plan ??= direct(
      feed.signal,
      ids.filter(ready),
      {
        every: leads ? 0 : direction.every,
        scene: leads ? leads.scene : direction.scene,
        asked: direction.asked * 1000 + follows,
      },
      Object.keys(scenes).filter(ready),
    );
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
) {
  let nearest: Slot | undefined;
  let distance = Infinity;
  for (const slot of shows) {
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
function band(id: string, t: number) {
  let slot: Slot | undefined;
  for (const other of shows.values())
    if (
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
) {
  let slot = ring ? band(id, t) : regular(id, w, h, t, intensity);
  if (ring && !slot) {
    w = Math.round(w / 2);
    h = Math.round((w * 9) / 16);
    slot = [...shows.values()].find(
      (s) => s.id === id && s.show.w === w && s.show.h === h,
    );
  }
  if (!slot) shows.add((slot = { show: new Show(scenes, w, h), id, used: t }));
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
): Picture | undefined {
  standing = !capable();
  if (standing) return;
  const id = known(name);
  const current = listen(t, music);
  if (!sceneReady(id, current)) return;
  w = Math.round(w);
  h = Math.round(h);
  const ring = w > h * 6;
  const show = screen(id, w, h, t, intensity, ring);
  return show.render(
    t,
    current,
    id === "auto" ? plan! : fixed(id),
    wears ? pose : undefined,
  )
    ? show.present(!ring)
    : undefined;
}
