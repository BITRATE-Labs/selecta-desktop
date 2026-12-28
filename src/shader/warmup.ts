// One queue for all surfaces using a WebGL context. Drivers can do work in
// parallel, but asking for an entire layout in one turn stalls slower cards.
export type Program = {
  program: WebGLProgram;
  at: (name: string) => WebGLUniformLocation | null;
  start: () => void;
  check: () => void;
};

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function compiler(gl: WebGL2RenderingContext) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const work = new WeakMap<Program, Promise<void>>();
  let tail = Promise.resolve();
  async function link(p: Program) {
    // Give the desk a chance to paint the progress message before the driver
    // starts work. Timers also reach hidden monitors, unlike animation frames.
    await wait(16);
    if (gl.isContextLost()) return;
    p.start();
    if (parallel) {
      while (
        !gl.isContextLost() &&
        !gl.getProgramParameter(p.program, parallel.COMPLETION_STATUS_KHR)
      ) {
        await wait(16);
      }
    } else {
      // A link status query can block. Let the driver start first.
      gl.flush();
      await wait(16);
    }
    if (!gl.isContextLost()) p.check();
  }
  return (p: Program) => {
    const existing = work.get(p);
    if (existing) return existing;
    const done = tail.then(() => link(p));
    // One unsupported effect must not cancel the queue.
    tail = done.catch(() => {});
    work.set(p, done);
    return done;
  };
}

/** Stop dispatching scenes on a new Take. The pass already on the GPU can
 * finish and be reused. On timeout, the drawn show stands in. */
export async function warmScenes(
  cold: string[],
  signal: AbortSignal,
  ask: (id: string) => Promise<void>,
  progress?: (done: number, total: number) => void,
) {
  if (!cold.length) return;
  let expired = false;
  async function load() {
    for (const [index, id] of cold.entries()) {
      if (expired || signal.aborted) return;
      progress?.(index, cold.length);
      await ask(id);
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      load(),
      new Promise<void>((done) => (timer = setTimeout(done, 10000))),
    ]);
    signal.throwIfAborted();
  } finally {
    expired = true;
    clearTimeout(timer);
  }
}
