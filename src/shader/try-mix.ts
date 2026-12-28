import { cells } from "./cells";
import { fixed, TWIN } from "./director";
import { capable, prepare } from "./engine";
import { FlashLimiter } from "./limiter";
import { scenes } from "./scenes";
import { prepareSample } from "./compositor";
import { Show } from "./show";
import { listener } from "./signals";

// One local example at 120 BPM. The real compositor draws it with its own
// feedback buffers. No cue, capture, live Director or deck is involved.
export async function tryMix(
  canvas: HTMLCanvasElement,
  sample: { group: "transitions" | "glitches"; id: number },
  beats: number,
  signal: AbortSignal,
  ready: () => void,
) {
  const ctx = canvas.getContext("2d");
  if (signal.aborted) return;
  if (!ctx || !capable()) throw Error("No preview");
  const transition = sample.group === "transitions";
  await prepareSample(transition ? sample.id : 0);
  if (signal.aborted) return;
  await prepare(scenes.tunnel);
  if (transition && !signal.aborted) await prepare(scenes.ink);
  if (signal.aborted) return;
  const duration = transition ? beats * 500 : 300;
  const { feed } = listener();
  Object.assign(feed.signal, {
    on: 1,
    energy: 0.72,
    bass: 0.7,
    mid: 0.6,
    high: 0.5,
  });
  if (sample.id === TWIN) {
    const pair = cells();
    const voices = ["a", "b"].map((id) => ({
      id,
      loud: 1,
      joins: true,
      stays: true,
    }));
    for (let i = 0; i < 40; i++) pair.frame(0.1, voices);
    feed.cells = pair.state;
    feed.signal.cells = 2;
  }
  const show = new Show(scenes, canvas.width, canvas.height, false);
  const limit = new FlashLimiter();
  let id = 0;
  try {
    await new Promise<void>((done, fail) => {
      let elapsed = 0,
        last = -Infinity;
      const stop = () => done();
      signal.addEventListener("abort", stop, { once: true });
      const paint = (time: number) => {
        if (signal.aborted) return done();
        if (time - last < 30) {
          id = requestAnimationFrame(paint);
          return;
        }
        // A slow first draw must not skip the whole 300 ms glitch.
        if (Number.isFinite(last)) elapsed += Math.min(65, time - last);
        last = time;
        const age = elapsed - 350;
        const mix = Math.min(1, Math.max(0, age / duration));
        const beat = elapsed / 500;
        Object.assign(feed.signal, {
          time: beat / 2,
          beat,
          phase: beat % 1,
          bar: (beat % 4) / 4,
          kick: Math.exp(-6 * (beat % 1)),
          bassTime: beat,
          midTime: beat,
          highTime: beat,
        });
        const plan = fixed(transition && age >= 0 ? "ink" : "tunnel");
        if (age >= 0 && mix < 1) {
          if (transition) {
            plan.from = "tunnel";
            plan.kind = sample.id;
            plan.mix = mix;
            if (sample.id === TWIN) {
              plan.close = mix < 0.75 ? mix / 0.75 : 0;
              plan.flew = mix < 0.75 ? -1 : (mix - 0.75) * beats;
            }
          } else {
            plan.glitch = sample.id;
            plan.seed = 9;
            plan.force = 1 - mix;
          }
        }
        try {
          const image = show.render(time, feed, plan) && show.present();
          if (!image) throw Error("No preview");
          ctx.drawImage(
            image.canvas,
            0,
            image.y,
            image.w,
            image.h,
            0,
            0,
            canvas.width,
            canvas.height,
          );
          limit.limit(ctx, time);
          if (!elapsed) ready();
          if (age > duration + 220) return done();
          id = requestAnimationFrame(paint);
        } catch (error) {
          fail(error);
        }
      };
      id = requestAnimationFrame(paint);
    });
  } finally {
    cancelAnimationFrame(id);
    show.dispose();
    limit.reset();
  }
}
