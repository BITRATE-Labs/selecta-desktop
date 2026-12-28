// One cache per page, shared by all sizes of picture. Start with enough to
// draw a scene. Extra transitions are only needed by the Director.
import { prepareChrome } from "./chrome";
import { mixer, type Composite } from "./composite";
import { DISSOLVE, MOSH, TWIN } from "./director";
import { compile, context, contextAge, settle, type Program } from "./engine";

type Pass = { program: Program; ready: boolean; done: Promise<void> };
let age = -1;
const built = new Map<Composite, Pass>();

function load(gl: WebGL2RenderingContext, key: Composite) {
  const generation = contextAge();
  if (age !== generation) {
    age = generation;
    built.clear();
  }
  const old = built.get(key);
  if (old) return old;
  const program = compile(gl, "mixer " + key, mixer(key));
  const pass: Pass = {
    program,
    ready: false,
    done: settle(gl, [program]).then(() => {
      pass.ready = generation === contextAge() && !gl.isContextLost();
    }),
  };
  built.set(key, pass);
  return pass;
}

const extras = ["transition", "trails"] as const;

/** Offline rendering needs every transition from the first frame. */
export async function prepareMixer(all = true) {
  const gl = context()?.gl;
  if (!gl) return;
  await load(gl, "base").done;
  // A card that cannot draw the logo still draws the scenes.
  await prepareChrome().catch(console.error);
  if (all) for (const key of extras) await load(gl, key).done;
}

/** Called between scenes while an automatic show is visible. */
export function warmTransition() {
  const gl = context()?.gl;
  const key = extras.find((id) => !built.has(id));
  if (!gl || !key) return false;
  void load(gl, key).done.catch(console.error);
  return true;
}

const changePass = (kind: number) =>
  kind === DISSOLVE || kind === MOSH ? "trails" : "transition";

/** A sample needs only its own pass. No logo or other transitions. */
export async function prepareSample(kind: number) {
  const gl = context()?.gl;
  if (!gl) return;
  await load(gl, "base").done;
  if (kind && kind !== TWIN) await load(gl, changePass(kind)).done;
}

export function compositor(gl: WebGL2RenderingContext, kind: number) {
  const base = load(gl, "base").program;
  if (!kind || kind === TWIN) return base;
  const pass = built.get(changePass(kind));
  return pass?.ready ? pass.program : base;
}
