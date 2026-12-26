// Shader scenes on the Stage page: one set of ears, one director, and one show
// per scene and size, drawn once per picture however many screens use it.
import type { Music } from "../stage-music";
import { director, fixed, TRAVELS, type Plan } from "./director";
import {
  capable,
  contextAge,
  isReady,
  prepare,
  setMark,
  type Picture,
} from "./engine";
import { readMark, type Mark, type Wear } from "./mark";
import { rotation, scenes } from "./scenes";
import { Show, prepareMixer } from "./show";
import { listener, type Feed, type Sound } from "./signals";

const ears = listener(),
  direct = director();
let feed: Feed | undefined,
  plan: Plan | undefined,
  heard = NaN;
const shows = new Set<{ show: Show; id: string; used: number }>();

export const hear = (sound: Sound, t: number) => ears.hear(sound, t);

let worn = "",
  mark: Mark | undefined,
  fault: string | undefined;
/** Puts on the logo Visuals asks for. Until it is read, scenes wear Selecta's. */
export function wearLogo(src: string | null, use: Wear) {
  if (!TRAVELS) return;
  const file = src && use !== "selecta" ? src : "";
  setMark(file && file === worn ? mark : undefined, use);
  // Back to Selecta's for a while: the last one stays ready.
  if (!file || file === worn) return;
  worn = file;
  mark = fault = undefined;
  readMark("image/" + encodeURIComponent(file)).then(
    (read) => {
      if (worn === file) mark = read;
    },
    (e) => {
      if (worn === file) fault = e instanceof Error ? e.message : String(e);
    },
  );
}
export const logoFault = () => fault;

/** A scene that was renamed or removed is picked by the director instead. */
const known = (id: string) => (Object.hasOwn(scenes, id) ? id : "auto");

const asked = new Map<string, Promise<void>>();
let all: Promise<void> | undefined,
  askedAge = -1;
/** A lost GPU context takes every program with it, so ask again. */
function afresh() {
  if (askedAge === contextAge()) return;
  askedAge = contextAge();
  asked.clear();
  all = undefined;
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
/** Everything the director may want, one at a time so the page stays smooth. */
function askAll() {
  afresh();
  return (all ??= (async () => {
    await prepareMixer();
    for (const id of rotation) await ask(id);
  })());
}

/**
 * Compiles a scene before it goes live. After ten seconds the show goes on
 * without it: the drawn show stands in until the scene is ready.
 */
export async function checkShader(id: string) {
  if (!capable()) return;
  id = known(id);
  let first = ask(id === "auto" ? rotation[0] : id);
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
  if (heard !== t || !feed) {
    feed = ears.frame(t, music);
    plan = undefined;
    heard = t;
    for (const old of shows)
      if (t - old.used > 5000) {
        old.show.dispose();
        shows.delete(old);
      }
  }
  if (id === "auto") {
    void askAll();
    plan ??= direct(
      feed.signal,
      rotation.filter((s) => isReady(scenes[s])),
    );
    if (!plan) return;
  } else if (!isReady(scenes[id])) {
    void ask(id);
    return;
  }
  w = Math.round(w);
  h = Math.round(h);
  // Screens at different intensities need a picture each. A slider on the move
  // takes its own along: the nearest one that nobody has drawn yet.
  const same = [...shows.values()].filter(
    (s) => s.id === id && s.show.w === w && s.show.h === h,
  );
  const off = (s: (typeof same)[0]) => Math.abs(s.show.intensity - intensity);
  let slot: (typeof same)[0] | undefined =
    same.find((s) => !off(s)) ??
    same.filter((s) => s.used !== t).sort((a, b) => off(a) - off(b))[0];
  // Orbit's ring is far too long for a picture of its own. It wears a band of
  // the one the big screens show.
  if (w > h * 6) {
    slot = undefined;
    for (const other of shows.values())
      if (
        other.id === id &&
        t - other.used < 100 &&
        other.show.w < other.show.h * 2.5 &&
        other.show.w > other.show.h
      )
        slot = other;
    if (!slot) {
      w = Math.round(w / 2);
      h = Math.round((w * 9) / 16);
      slot = [...shows.values()].find(
        (s) => s.id === id && s.show.w === w && s.show.h === h,
      );
    }
  }
  if (!slot) shows.add((slot = { show: new Show(scenes, w, h), id, used: t }));
  slot.used = t;
  slot.show.intensity = intensity;
  return slot.show.render(t, feed, id === "auto" ? plan! : fixed(id))
    ? slot.show.present()
    : undefined;
}
