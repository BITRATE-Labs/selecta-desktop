// What someone who only listens should see: the songs reaching the master,
// steadied so cuts and scratches don't flicker. No imports, so
// Tests/heard.test.mjs runs these rules in Node. `level` is the channel after
// its trim, EQ, fader and crossfader (`Levels.a` to `h`), so the engine has
// already applied the mixer.
export const RULE = {
  // As Stage visuals (stage.ts `rank`, stage-music.ts): what counts as sound.
  on: 0.02,
  off: 0.01,
  attack: 60,
  release: 350,
  /** Sound needed before a song arrives, and silence before it leaves. */
  enterMs: 400,
  /** Or this long of hits with gaps, such as a clap loop: alone, or not. */
  sparseAloneMs: 1200,
  sparseMs: 8000,
  holdMs: 4000,
  /** The entrance and the exit. */
  inMs: 900,
  outMs: 700,
  /** Wave points per second of a song. */
  rate: 16,
  /** Songs on screen at once. */
  most: 4,
};
const palette = [
  "#39dce2",
  "#ff9853",
  "#bd9aff",
  "#61e3a2",
  "#ff738d",
  "#ffd265",
];

export type Channel = { id: string; playing: boolean; level: number };
export type Label = "Now playing" | "Mixing in" | "Fading out";
export type Rider = {
  id: string;
  /** The deck it was last heard on. */
  deck: number;
  /** How long another deck with this song has been clearly louder. */
  rival: number;
  color: string;
  label: Label;
  since: number;
  /** How long another label has been due. */
  turn: number;
  /** 0 away, 1 here; runs back down on the way out. */
  grow: number;
  loud: number;
  /** Its recent loudest, to tell when it is going away. */
  peak: number;
  share: number;
  /** 0..1: how big it looks. */
  size: number;
  leaving: boolean;
  /** Leaving for a louder song, though it still plays. */
  bumped: boolean;
};
type Sound = {
  env: number;
  loud: number;
  sure: number;
  /** Since it was first heard, without two seconds' silence. */
  around: number;
  /** Since it was last above the threshold. */
  hush: number;
  quiet: number;
  ready: boolean;
};

const clamp = (x: number) => Math.max(0, Math.min(1, x));
/** One-pole smoothing with separate times (ms) up and down. */
export const ease = (
  v: number,
  to: number,
  dt: number,
  up: number,
  down = up,
) => v + (to - v) * (1 - Math.exp(-dt / (to > v ? up : down)));

export class Heard {
  readonly tracks = new Map<string, Rider>();
  private seen = new Map<string, Sound>();
  /** Smoothed level of each deck. */
  private decks: number[] = [];
  /** How long a waiting song has been clearly louder than one in the lane. */
  private push = 0;
  private at = -1;
  private next = 0;

  live() {
    return [...this.tracks.values()].filter((k) => !k.leaving);
  }

  step(channels: readonly Channel[], master: number, t: number) {
    const gap = this.at < 0 ? 0 : t - this.at;
    const dt = Math.max(0, Math.min(200, gap));
    this.at = t;
    // A hidden tab draws nothing. Songs that ended meanwhile go right away.
    if (gap > RULE.holdMs)
      for (const s of this.seen.values()) {
        s.env = 0;
        s.quiet = RULE.holdMs - 600;
      }
    // The same song on two decks is one song.
    const now = new Map<string, { level: number; decks: number[] }>();
    channels.forEach(({ id, playing, level }, deck) => {
      if (!playing || !(master > 0.0001)) level = 0;
      const { attack, release } = RULE;
      this.decks[deck] = ease(
        this.decks[deck] ?? 0,
        level,
        dt,
        attack,
        release,
      );
      if (!id) return;
      const song = now.get(id);
      if (!song) now.set(id, { level, decks: [deck] });
      else {
        song.level = Math.max(song.level, level);
        song.decks.push(deck);
      }
    });
    for (const id of this.seen.keys()) if (!now.has(id)) this.seen.delete(id);
    for (const k of this.tracks.values()) if (!now.has(k.id)) k.leaving = true;
    for (const [id, { level, decks }] of now) {
      this.hear(id, level, dt);
      const k = this.tracks.get(id);
      if (k) k.deck = this.pick(k, decks, dt);
    }
    this.admit(now, t, dt);
    this.shape(t, dt);
  }

  private hear(id: string, level: number, dt: number) {
    let s = this.seen.get(id);
    if (!s) {
      s = { env: 0, loud: 0, sure: 0, around: 0, hush: 9e9, quiet: 0 } as Sound;
      this.seen.set(id, s);
    }
    const on = level > RULE.on;
    s.env = ease(s.env, level, dt, RULE.attack, RULE.release);
    s.loud = ease(s.loud, s.env, dt, 300, 900);
    s.hush = on ? 0 : s.hush + dt;
    s.quiet = s.env < RULE.off ? s.quiet + dt : 0;
    s.around = s.hush < 2000 ? s.around + dt : 0;
    s.sure += on ? dt : -0.75 * dt;
    s.sure = Math.max(0, Math.min(RULE.enterMs, s.sure));
    const alone = !this.live().some((k) => k.id !== id && this.hush(k) < 1000);
    if (on && s.around >= (alone ? RULE.sparseAloneMs : RULE.sparseMs))
      s.sure = RULE.enterMs;
    if (s.sure >= RULE.enterMs) s.ready = true;
    else if (s.quiet) s.ready = false;
    const k = this.tracks.get(id);
    if (!k) return;
    // Heard again on its way out: turn round, without a second entrance.
    if (on && !k.bumped) k.leaving = false;
    if (s.quiet >= RULE.holdMs) k.leaving = true;
    k.loud = s.loud;
  }

  private hush(k: Rider) {
    return this.seen.get(k.id)?.hush ?? Infinity;
  }

  /**
   * The deck a song's wave follows. Two copies can be at different places, so
   * another one must be clearly louder for a while to take over.
   */
  private pick(k: Rider, decks: number[], dt: number) {
    const best = this.loudest(decks);
    if (!decks.includes(k.deck)) return best;
    const lead = this.decks[best] > this.decks[k.deck] * 1.3;
    k.rival = lead ? k.rival + dt : 0;
    return k.rival < 400 ? k.deck : best;
  }
  private loudest(decks: number[]) {
    return decks.reduce((a, b) => (this.decks[b] > this.decks[a] ? b : a));
  }

  /** Lets songs in, loudest first. A full lane changes only for a clear lead. */
  private admit(now: Map<string, { decks: number[] }>, t: number, dt: number) {
    const waiting = [...this.seen]
      .filter(([id, s]) => s.ready && !this.tracks.has(id))
      .sort((a, b) => b[1].loud - a[1].loud);
    while (waiting.length && this.tracks.size < RULE.most) {
      const [id] = waiting.shift()!;
      this.tracks.set(id, this.enter(id, this.loudest(now.get(id)!.decks), t));
    }
    const live = this.live();
    const least = live.reduce((a, k) => (k.loud < a.loud ? k : a), live[0]);
    const pressed =
      live.length === RULE.most &&
      waiting.length &&
      waiting[0][1].loud > least.loud * 1.5;
    this.push = pressed ? this.push + dt : 0;
    if (this.push >= 1000) least.leaving = least.bumped = true;
  }

  private enter(id: string, deck: number, t: number): Rider {
    const used = new Set([...this.tracks.values()].map((k) => k.color));
    while (used.has(palette[this.next % palette.length])) this.next++;
    const { loud } = this.seen.get(id)!;
    return {
      id,
      deck,
      rival: 0,
      color: palette[this.next++ % palette.length],
      label: this.live().length ? "Mixing in" : "Now playing",
      since: t,
      turn: 0,
      grow: 0,
      loud,
      peak: loud,
      share: 0,
      size: 0,
      leaving: false,
      bumped: false,
    };
  }

  private shape(t: number, dt: number) {
    const live = this.live();
    const sum = live.reduce((a, k) => a + k.loud, 0) || 1;
    for (const k of this.tracks.values()) {
      k.share = k.leaving ? 0 : k.loud / sum;
      const want = k.leaving
        ? k.size
        : (0.3 + 0.7 * k.share ** 0.6) *
          (0.35 + 0.65 * Math.min(1, k.loud / 0.2));
      k.size = k.grow === 0 ? want : ease(k.size, want, dt, 250, 400);
      k.grow = clamp(k.grow + (k.leaving ? -dt / RULE.outMs : dt / RULE.inMs));
      k.peak = Math.max(k.loud, ease(k.peak, k.loud, dt, 20000));
      if (k.leaving) {
        k.label = "Fading out";
        if (k.grow === 0) this.tracks.delete(k.id);
        continue;
      }
      const [label, wait] = this.label(k, live, t);
      k.turn = label === k.label ? 0 : k.turn + dt;
      if (k.turn < wait) continue;
      k.label = label;
      k.turn = 0;
    }
  }

  /** What to call a song, and how long that must hold before it shows. */
  private label(k: Rider, live: Rider[], t: number): [Label, number] {
    // Silent, or the only sound left after a cut. A second covers the gaps of
    // a chopped crossfader and a clap loop; a lone song may pause for longer.
    if (this.hush(k) >= (live.length < 2 ? 2500 : 1000))
      return ["Fading out", 0];
    if (live.every((o) => o === k || this.hush(o) >= 1000))
      return ["Now playing", 0];
    // Nearly an even part of the mix: 45% of two songs, 30% of three.
    if (k.share >= 0.9 / live.length) return ["Now playing", 700];
    const low = k.label === "Fading out" ? 0.5 : 0.35;
    if (k.loud < k.peak * low) return ["Fading out", 700];
    return k.label === "Mixing in" && t - k.since < 30000
      ? [k.label, 0]
      : ["Now playing", 700];
  }
}

/** Height a name takes in the list over the waves (listen-waves.css). */
export const ROW = { top: 14, height: 42 };
/**
 * A name's place and strength by `grow`: its room opens before it fades in,
 * and closes once it has faded out, so names never cross.
 */
export const nameplate = (grow: number, still: boolean) => ({
  room: still ? +(grow > 0.5) : smooth(clamp(2 * grow)),
  alpha: smooth(clamp(2 * grow - 1)),
});
/**
 * The most each wave may add to the pile, top song first. They share `room`,
 * so the top face stays under the names, and every song keeps a band.
 */
export function bands(
  songs: readonly { size: number; grow: number }[],
  full: number,
  room: number,
) {
  const want = songs.map(
    (k) => full * (0.15 + 0.85 * k.size ** 3) * smooth(k.grow),
  );
  const sum = want.reduce((a, b) => a + b, 0);
  return want.map((x) => x * Math.min(1, Math.max(0, room) / (sum || 1)));
}

/** Where song `j` of `n` rides, as a share of the width. */
export const slot = (j: number, n: number) =>
  n === 2 ? [0.27, 0.73][j] : (j + 0.5) / n;

export const smooth = (p: number) => p * p * (3 - 2 * p);
/**
 * A rider's offset from its place on the wave, 0..1 of the lane: it hops in
 * from the right and dives out to the left. Reduced motion only fades.
 */
export function pose(grow: number, leaving: boolean, still: boolean) {
  if (still || grow >= 1)
    return { x: 0, lift: 0, tilt: 0, alpha: still ? grow : 1 };
  const away = 1 - smooth(grow);
  return leaving
    ? { x: -0.22 * away, lift: -0.55 * away, tilt: -1.2 * away, alpha: 1 }
    : {
        x: away,
        lift: 0.14 * Math.sin(Math.PI * grow),
        tilt: 1.2 * away,
        alpha: 1,
      };
}

/** Smooth heights (0..1), `RULE.rate` a second, from a four-byte picture. */
export function heights(bins: Uint8Array, seconds: number) {
  const n = bins.length >> 2;
  if (!n || !(seconds > 0)) return new Float32Array();
  // Bytes hold the square root of peak, bass, body and treble.
  const power = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [peak, bass, body] = [0, 1, 2].map(
      (b) => (bins[4 * i + b] / 255) ** 2,
    );
    power[i] = Math.min(1, 0.52 * peak + 0.63 * bass + 0.4 * body);
  }
  const out = new Float32Array(Math.round(seconds * RULE.rate));
  const step = n / out.length;
  const reach = Math.max(1, 1.5 * step);
  for (let i = 0; i < out.length; i++) {
    const at = (i + 0.5) * step - 0.5;
    let sum = 0,
      weight = 0;
    const last = Math.min(n - 1, Math.floor(at + reach));
    for (let j = Math.max(0, Math.ceil(at - reach)); j <= last; j++) {
      const w = 1.001 - Math.abs(j - at) / reach;
      sum += w * power[j];
      weight += w;
    }
    out[i] = Math.min(1, (1.12 * sum) / (weight || 1));
  }
  return out;
}

/** A song's words. Nothing of a private or untitled one leaves here. */
export function labelled(song?: {
  title?: string | null;
  artist?: string | null;
  privateTrack?: boolean;
  privateList?: boolean;
}): { title: string; artist: string; secret?: true } {
  const title = song?.title?.trim();
  if (!title || song?.privateTrack || song?.privateList)
    return { title: "Secret song", artist: "", secret: true };
  return { title, artist: song?.artist?.trim() ?? "" };
}

// The choice between the simple view and the DJ view, on this device.
const key = "selecta-listen-view";
type Store = Pick<Storage, "getItem" | "setItem">;
export function simpleWanted(store?: Store) {
  try {
    return (store ?? localStorage).getItem(key) !== "dj";
  } catch {
    return true;
  }
}
export function rememberSimple(simple: boolean, store?: Store) {
  try {
    const changed = simpleWanted(store) !== simple;
    (store ?? localStorage).setItem(key, simple ? "simple" : "dj");
    return changed;
  } catch {
    return false;
  }
}

type Desk = {
  review?: unknown;
  room?: {
    role: string;
    group?: { people: { role: string; access: string }[] };
  } | null;
  view: {
    board: {
      decks: readonly {
        owner?: string | null;
        offered?: boolean;
        recipient?: string | null;
      }[];
    };
  };
};
/** On the shared desk: whether this visit gets the simple page. */
export class Visit {
  private listener = false;
  /**
   * True for a listener who holds no deck and isn't being passed one by name.
   * `joining` is someone still on their way in from a room link, `chosen` the
   * saved view. An ended room, a rejoin and leaving all empty the list of
   * people, so a listener stays one until the room says otherwise.
   */
  simple(s: Desk, joining: boolean, chosen: boolean) {
    if (s.review) return false;
    const role = s.room?.role;
    const me = s.room?.group?.people.find((p) => p.role === role);
    if (me)
      return (this.listener =
        me.access === "listener" &&
        !s.view.board.decks.some(
          (d) => d.owner === role || (d.offered && d.recipient === role),
        ));
    // Left from the DJ view: back to practice on the desk.
    if (!s.room?.group && !chosen) this.listener = false;
    return this.listener || joining;
  }
}
