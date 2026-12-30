// One screen's worth of shaders: a fixed scene, or whatever the director says.
// When two scenes meet, a glitch hits or the intensity is down, one more pass
// mixes the finished pictures. Otherwise a scene goes out as it is.
import {
  buffer,
  context,
  contextAge,
  drop,
  inkNow,
  listenIn,
  markNow,
  Meter,
  pass,
  present,
  Run,
  sample,
  strained,
  triangle,
  type Buffer,
  type Program,
} from "./engine";
import { Chrome } from "./chrome";
import { MELT, type Plan } from "./director";
import { compositor } from "./compositor";
export { prepareMixer } from "./compositor";
import type { Pose } from "./logo";
import type { Scene } from "./scene";
import { wearTints } from "./tint";
import type { Feed } from "./signals";

function closeFeed(feed: Feed, soft: number, close: number): Feed {
  if (soft < 1) {
    const { signal: s } = feed,
      k = 0.2 + 0.8 * soft;
    const [kick, snare, hat, drop] = [s.kick, s.snare, s.hat, s.drop];
    return {
      ...feed,
      close,
      signal: {
        ...s,
        ...{ kick: kick * k, snare: snare * k, hat: hat * k, drop: drop * k },
      },
    };
  }
  return { ...feed, close };
}

function pullAt(signal: Feed["signal"], soft: number) {
  // A drop we can see coming: everything pulls in and sinks a little, and the
  // hit throws it out and lights the whole frame. No scene can miss it.
  const { due, dropAge, on, punch } = signal;
  const close = due < 0.6 && due > -0.15 ? 1 - Math.max(0, due) / 0.6 : 0;
  return (
    soft *
    punch *
    (0.1 * close * close * (3 - 2 * close) -
      (dropAge < 2 && on > 0.5 ? 0.12 * Math.exp(-dropAge * 4) : 0))
  );
}

type Drawing = {
  gl: WebGL2RenderingContext;
  feed: Feed;
  plan: Plan;
  t: number;
  ms: number;
  steps: number;
  soft: number;
};

function needsMix(
  { feed, plan, soft }: Drawing,
  old: Buffer | undefined,
  dark: number,
  pull: number,
  land: number,
) {
  const { cells, broke, dropAge } = feed.signal;
  return (
    !!old ||
    plan.force > 0 ||
    soft < 1 ||
    (feed.cells.division.mode !== "off" &&
      (cells > 1 || (broke > 0 && dropAge < 9))) ||
    dark > 0 ||
    Math.abs(pull) > 0.0005 ||
    land >= 0
  );
}

function controls(
  { feed, plan, soft, steps }: Drawing,
  old: Buffer | undefined,
  dark: number,
  land: number,
  pull: number,
  rate: number,
) {
  const { punch, drops } = feed.signal;
  // 0 is the logo's colour, 1 the track's own, and from 2 that of its cell.
  const divided = feed.cells.division.mode !== "off";
  const cell = divided ? feed.cells.decks.indexOf(feed.signal.momentDeck) : -1,
    mine = plan.tinted ? (cell < 0 ? 1 : cell + 2) : 0;
  return [
    old ? plan.kind : 0,
    plan.mix,
    plan.glitch,
    plan.force,
    plan.seed % 977,
    plan.flew,
    soft,
    steps,
    dark,
    land,
    (0.3 + 0.7 * soft) * punch,
    drops % 600,
    divided ? feed.signal.broke * soft : 0,
    mine,
    pull,
    rate,
  ];
}

export class Show {
  /** 1 is everything a scene has. Lower is calmer. */
  intensity = 1;
  readonly runs = new Map<string, Run>();
  private scenes: Record<string, Scene>;
  private adapt: boolean;
  readonly w: number;
  readonly h: number;
  private pair?: [Buffer, Buffer];
  private age = -1;
  private last = NaN;
  private shown?: Buffer;
  /** The same without the logo. */
  private bare?: Buffer;
  private chrome = new Chrome();
  private meter = new Meter();
  /** Which picture the ends of a change are at, eased. */
  private ends?: { of: string; at: number[] };
  /** The last of the old scene, on a machine that cannot draw two. It melts
   * from there, or where it was already opening it stands in as it was. */
  private still?: { of: string; from: number; melts: boolean; picture: Buffer };
  /** The change that is on, and what this machine can afford of it. Said once,
   * so that an opening never goes back. */
  private afford?: {
    of: string;
    both: boolean;
    since: number;
    pass?: Program;
    kind?: number;
  };
  private far = 0;
  private rate = 0.1;
  private beat = NaN;
  private dark = 0;
  private hushed = 0;

  constructor(
    scenes: Record<string, Scene>,
    w: number,
    h: number,
    adapt = true,
  ) {
    this.scenes = scenes;
    this.w = w;
    this.h = h;
    this.adapt = adapt;
  }

  /** GPU time of the scenes on screen, where the browser can tell. */
  gpuMs = NaN;

  /** The round things in the two pictures. The eye follows, it never jumps. */
  private aim(plan: Plan, ms: number) {
    const aspect = this.w / this.h;
    const of = (id: string) => {
      const own = this.runs.get(id)?.own;
      return (own && this.scenes[id].focus?.(own, aspect)) ?? [0, 0, 0.25];
    };
    const at = [...of(plan.from!), ...of(plan.scene)],
      name = plan.from + ">" + plan.scene;
    if (this.ends?.of !== name || at.some((v) => !Number.isFinite(v)))
      this.ends = { of: name, at: at.map((v) => (Number.isFinite(v) ? v : 0)) };
    else
      this.ends.at.forEach(
        (v, i, all) => (all[i] = v + (at[i] - v) * (1 - Math.exp(-ms / 220))),
      );
    return this.ends.at;
  }

  /** Draws the picture for time t (ms), and the logo over it. Returns false if
   * the GPU is away. */
  render(t: number, feed: Feed, plan: Plan, logo?: Pose): boolean {
    // During a fade one surface can request this frame bare before another
    // requests the logo. Reuse the scenery and add the logo at most once.
    if (this.last === t) {
      if (!this.shown || !logo || this.shown !== this.bare) return !!this.shown;
    } else {
      if (!this.scenery(t, feed, plan)) return false;
      this.bare = this.shown;
    }
    const mark = logo && markNow();
    if (mark)
      this.shown = this.chrome.draw(context()!.gl, mark, this.bare!, t, logo);
    else this.chrome.rest();
    this.gpuMs += this.chrome.gpuMs;
    return true;
  }
  private slow(plan: Plan, was: Run | undefined) {
    return (
      this.adapt &&
      !!was?.picture &&
      (was.scale < 0.6 || (this.runs.get(plan.scene)?.scale ?? 1) < 0.6)
    );
  }

  private budget(plan: Plan, was: Run | undefined, t: number) {
    const change = plan.from && plan.from + ">" + plan.scene;
    if (!change) this.afford = undefined;
    else if (this.afford?.of !== change)
      this.afford = { of: change, both: !this.slow(plan, was), since: t };
    return this.afford;
  }

  private transition(
    gl: WebGL2RenderingContext,
    t: number,
    plan: Plan,
    was: Run | undefined,
  ) {
    // A machine that already struggles does not draw two scenes at once. In a
    // wind-up it keeps the old one. Then the last of it melts off the new one.
    const afford = this.budget(plan, was, t);
    if (afford && !afford.both && plan.opens)
      plan = {
        ...{ ...plan, scene: plan.from!, from: undefined },
        ...{ kind: 0, mix: 1, close: 0 },
      };
    else if (afford && was?.picture && this.still?.of !== plan.from) {
      // It turned out too much halfway: the old one stands still from here on,
      // before the page has to make everything coarser.
      const over = this.adapt && t - afford.since > 500 && strained(t) > 500;
      if (!afford.both || over || this.slow(plan, was))
        this.keep(gl, plan, was, !afford.both);
    }
    if (!plan.from) this.keep(gl);
    return plan;
  }

  private prepareRuns(plan: Plan, was: Run | undefined) {
    // The eye is still on the old one while the new one winds up.
    if (was) was.leaving = !plan.opens && was !== this.runs.get(plan.scene);
    const now = this.runs.get(plan.scene);
    if (now) now.leaving = false;
    if (was?.picture && plan.from) this.made(plan.scene).steep(was.picture);
  }

  private draw(id: string, t: number, feed: Feed) {
    const run = this.made(id);
    return run.render(t, feed) ? run : undefined;
  }

  private releaseIdle(plan: Plan, from: Run | undefined) {
    for (const [id, idle] of this.runs)
      if (id !== plan.scene && !(from && id === plan.from)) idle.rest();
  }

  private shade(signal: Feed["signal"], ms: number) {
    const { hush, due, punch, dropAge } = signal;
    // With every fader down it goes dark.
    this.hushed = hush ? this.hushed + ms : 0;
    const sink =
      this.hushed > 90
        ? 0.8
        : due < 1 && due > -0.15
          ? 0.8 * punch * (1 - Math.max(0, due)) ** 2
          : 0;
    this.dark =
      dropAge < 0.2
        ? 0
        : this.dark + (sink - this.dark) * (1 - Math.exp(-ms / 35));
    return this.dark < 0.004 ? 0 : this.dark;
  }

  private speed(plan: Plan, old: Buffer | undefined, beat: number) {
    // How fast the change goes, in parts of it a beat.
    const passed = beat - this.beat;
    if (old && passed > 0 && plan.mix > this.far)
      this.rate +=
        ((plan.mix - this.far) / passed - this.rate) * Math.min(1, passed * 2);
    if (!old) this.rate = 0.12;
    this.far = old ? plan.mix : 0;
    this.beat = beat;
  }

  private beginTrails(
    gl: WebGL2RenderingContext,
    first: Buffer,
  ): [Buffer, Buffer] {
    const make = () => buffer(gl, this.w, this.h, { half: false, wrap: true });
    const pair: [Buffer, Buffer] = [make(), make()];
    this.pair = pair;
    // Trails start from what was on screen a moment ago.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, first.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, pair[0].fbo);
    gl.blitFramebuffer(
      ...([0, 0, first.w, first.h, 0, 0, this.w, this.h] as const),
      ...([gl.COLOR_BUFFER_BIT, gl.NEAREST] as const),
    );
    return pair;
  }

  private scenery(t: number, feed: Feed, plan: Plan): boolean {
    const steps = Number.isFinite(this.last)
      ? Math.min(3, ((t - this.last) * 60) / 1000)
      : 1;
    const ms = Number.isFinite(this.last) ? Math.min(100, t - this.last) : 0;
    this.last = t;
    this.shown = undefined;
    const c = context();
    if (!c || c.gl.isContextLost()) return false;
    const { gl } = c;
    if (this.age !== contextAge()) {
      this.pair = this.still = undefined;
      this.afford = undefined;
    }
    this.age = contextAge();
    const soft = Math.max(0, Math.min(1, this.intensity));
    feed = closeFeed(feed, soft, plan.close);
    // A track without colours of its own takes those of the logo.
    wearTints(inkNow());
    return this.scenesAt({ gl, t, ms, steps, feed, soft, plan });
  }

  private scenesAt(draw: Drawing) {
    const { gl, t, feed } = draw;
    let { plan } = draw;
    const was = plan.from ? this.runs.get(plan.from) : undefined;
    plan = this.transition(gl, t, plan, was);
    const still = this.still;
    this.prepareRuns(plan, was);
    const run = this.draw(plan.scene, t, feed);
    const from =
      plan.from && !still ? this.draw(plan.from, t, feed) : undefined;
    this.releaseIdle(plan, from);
    if (!run?.picture) return false;
    const old = still?.picture ?? from?.picture;
    if (still?.melts)
      plan = {
        ...{ ...plan, kind: plan.keepKind ? plan.kind : MELT },
        mix: Math.max(0, (plan.mix - still.from) / (1 - still.from)),
      };
    draw.plan = plan;
    return this.combine(draw, run.picture, old, run.gpuMs + (from?.gpuMs ?? 0));
  }

  // Keep a fade from changing style if its effect finishes loading mid-way.
  private mixPass(gl: WebGL2RenderingContext, kind: number) {
    const change = this.afford;
    if (!kind || !change) return compositor(gl, kind);
    if (!change.pass || change.kind !== kind) {
      change.kind = kind;
      change.pass = compositor(gl, kind);
    }
    return change.pass;
  }

  private combine(
    draw: Drawing,
    picture: Buffer,
    old: Buffer | undefined,
    gpuMs: number,
  ) {
    const { gl, feed, soft, ms, plan } = draw;
    const { dropAge, on, beat } = feed.signal;
    const pull = pullAt(feed.signal, soft);
    const dark = this.shade(feed.signal, ms);
    const land = dropAge < 1.2 && on > 0.5 ? dropAge : -1;
    this.speed(plan, old, beat);
    const mixing = needsMix(draw, old, dark, pull, land);
    this.gpuMs = gpuMs + (mixing ? this.meter.ms || 0 : 0);
    if (!mixing) {
      this.free(gl);
      this.shown = picture;
      return true;
    }
    const pair = this.pair ?? this.beginTrails(gl, old ?? picture);
    const p = this.mixPass(gl, old ? plan.kind : 0);
    p.check();
    const own = controls(draw, old, dark, land, pull, this.rate);
    gl.disable(gl.BLEND);
    const timed = this.meter.begin(gl, draw.t);
    pass(gl, p, pair[1]);
    listenIn(gl, p, pair[1], feed, own);
    sample(gl, p, "uPrev", 0, pair[0].tex);
    if (old) gl.uniform3fv(p.at("uFocus"), this.aim(plan, ms));
    sample(gl, p, "uSim", 1, (old ?? picture).tex);
    sample(gl, p, "uBloom", 2, picture.tex);
    triangle(gl);
    if (timed) this.meter.end(gl);
    pair.reverse();
    this.shown = pair[0];
    return true;
  }

  private made(id: string) {
    let run = this.runs.get(id);
    if (!run) {
      run = new Run(this.scenes[id], this.w, this.h, this.adapt);
      this.runs.set(id, run);
    }
    return run;
  }
  /** Holds on to the last picture of a scene, or lets go of it. */
  private keep(
    gl: WebGL2RenderingContext,
    plan?: Plan,
    run?: Run,
    melts = false,
  ) {
    if (this.still) drop(gl, this.still.picture);
    this.still = undefined;
    const from = run?.picture;
    if (!plan || !from) return;
    const picture = buffer(gl, from.w, from.h, { half: false, wrap: true });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, picture.fbo);
    gl.blitFramebuffer(
      ...([0, 0, from.w, from.h, 0, 0, from.w, from.h] as const),
      ...([gl.COLOR_BUFFER_BIT, gl.NEAREST] as const),
    );
    this.still = {
      ...{ of: plan.from!, from: Math.min(0.9, plan.mix) },
      ...{ melts, picture },
    };
  }
  private free(gl: WebGL2RenderingContext) {
    if (this.pair) drop(gl, ...this.pair);
    this.pair = undefined;
  }
  /** The finished picture on the shared canvas, for one drawImage. */
  present(logo = true) {
    const c = context(),
      from = logo ? this.shown : this.bare;
    return c && from && this.age === contextAge()
      ? present(c.gl, c.canvas, from)
      : undefined;
  }
  dispose() {
    const gl = context()?.gl;
    this.runs.forEach((run) => run.rest());
    if (gl && this.age === contextAge()) {
      this.free(gl);
      this.keep(gl);
    }
    this.meter.clear(gl);
    this.chrome.rest();
    this.pair = this.shown = this.bare = this.still = undefined;
  }
}
