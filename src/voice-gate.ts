// Decides when the DJs in a voice chat hear this microphone. Every outgoing
// sample passes through here. No runtime imports: src/voice-gate-worklet.ts
// runs it on the audio thread and Tests/voice-gate.test.mjs in Node.

/** What the page allows right now. `voice` opens by itself on speech. */
export type Allow = "off" | "talk" | "voice";
export type GateSettings = {
  /** dBFS, or null to follow the room. */
  threshold: number | null;
  /** How long voice activity stays open after the last sound. */
  hang: number;
  gain: number;
};
export type GateReport = {
  /** Loudest speech-band frame since the last report, dBFS. */
  level: number;
  threshold: number;
  open: boolean;
  /** Voice activity gave up: the room is as loud as a voice. */
  loud: boolean;
};

const FRAME = 0.01;
/** The page renews its permission well inside this. */
const LEASE = 0.5;
/** Sound is this late, so the first syllable survives detection and keys. */
const AHEAD = 0.04;
const FADE = 0.008;
const QUIET = -50;
const LOUD = -20;
/** Frames, 10 ms each: a vowel, by when one must have come, and the longest
 * anyone talks without a breath. */
const VOWEL = 10;
const PROOF = 60;
const BREATH = 1000;
const db = (power: number) => 10 * Math.log10(power + 1e-10);

/** RBJ low or high pass. */
class Pass {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private b0: number;
  private b1: number;
  private a1: number;
  private a2: number;
  constructor(hz: number, rate: number, high: boolean) {
    const w = (2 * Math.PI * hz) / rate;
    const alpha = Math.sin(w) / Math.SQRT2;
    const cos = Math.cos(w);
    this.b0 = (high ? 1 + cos : 1 - cos) / 2 / (1 + alpha);
    this.b1 = (high ? -2 : 2) * this.b0;
    this.a1 = (-2 * cos) / (1 + alpha);
    this.a2 = (1 - alpha) / (1 + alpha);
  }
  next(x: number) {
    const y =
      this.b0 * (x + this.x2) +
      this.b1 * this.x1 -
      this.a1 * this.y1 -
      this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    return (this.y1 = y);
  }
}

export class VoiceGate {
  private settings: GateSettings = { threshold: null, hang: 400, gain: 1 };
  private allowed: Allow = "off";
  private lease = 0;
  private high: Pass;
  private low: Pass;
  private size: number;
  private power = 0;
  private filled = 0;
  private delay: Float32Array;
  private head = 0;
  /** Samples still to play after a Talk ends, so its last sound is heard. */
  private tail = 0;
  private gain = 0;
  /** The last 3 s of frame levels: everything, and with nobody speaking. */
  private past = new Float32Array(300).fill(QUIET);
  private idle = new Float32Array(300).fill(QUIET - 10);
  private sorted = new Float32Array(300);
  private at = 0;
  private idleAt = 0;
  /** One bit per frame above the threshold, newest lowest. */
  private recent = 0;
  /** Frames held back until it is clear they did not start a word. */
  private pending: number[] = [];
  /** How long the level has stayed up, and the longest of this opening. */
  private up = 0;
  private longest = 0;
  private since = 0;
  private quiet = 0;
  private speech = false;
  private loud = false;
  private over = 0;
  /** Frames since the last breath while open. */
  private nonstop = 0;
  private heard = 0;
  private peak = -100;
  private limit = QUIET;

  private rate: number;

  constructor(rate: number) {
    this.rate = rate;
    this.high = new Pass(150, rate, true);
    this.low = new Pass(4000, rate, false);
    this.size = Math.round(rate * FRAME);
    this.delay = new Float32Array(Math.round(rate * AHEAD));
  }
  set(settings: GateSettings) {
    this.settings = settings;
  }
  /** The page calls this about ten times a second. Silence from it is "off". */
  allow(mode: Allow) {
    if (this.allowed === "talk" && mode === "off")
      this.tail = this.delay.length;
    if (mode !== this.allowed) this.speech = false;
    this.allowed = mode;
    this.lease = this.rate * LEASE;
  }
  /** Mute: nothing already in the look-ahead is heard either. */
  cut() {
    this.allowed = "off";
    this.tail = 0;
    this.speech = false;
  }
  get open() {
    return (
      this.allowed === "talk" ||
      (this.allowed === "voice" && this.speech && !this.loud)
    );
  }
  report(): GateReport {
    const level = this.peak;
    this.peak = -100;
    return {
      level,
      threshold: this.limit,
      open: this.open,
      loud: this.loud,
    };
  }
  private rank(levels: Float32Array, n: number) {
    this.sorted.set(levels);
    this.sorted.sort();
    return this.sorted[n];
  }
  private background(level: number) {
    this.idle[this.idleAt] = level;
    this.idleAt = (this.idleAt + 1) % this.idle.length;
  }
  /** Above the quiet moments, and above what the room did while nobody spoke,
   * such as music from the monitors. */
  private follow() {
    const wanted = Math.max(
      this.rank(this.past, 30) + 10,
      this.rank(this.idle, 285) + 4,
    );
    this.limit = Math.max(QUIET, Math.min(LOUD, wanted));
    // For three seconds on end. A dropped controller is not a loud room.
    this.over = wanted > LOUD ? this.over + 1 : 0;
    if (this.over >= 30) this.loud = true;
    else if (!this.over && this.quiet >= 100) this.loud = false;
  }
  private frame(level: number) {
    // A muted track is digital silence. It says nothing about the room.
    if (level < -95) {
      this.recent = this.up = 0;
      if (++this.quiet * 10 >= this.settings.hang) this.speech = false;
      return;
    }
    this.heard++;
    this.peak = Math.max(this.peak, level);
    this.past[this.at] = level;
    this.at = (this.at + 1) % this.past.length;
    const { threshold, hang } = this.settings;
    if (threshold !== null) {
      this.limit = threshold;
      this.loud = false;
    } else if (this.at % 10 === 0) this.follow();
    const above = level > this.limit;
    this.recent = ((this.recent << 1) | (above ? 1 : 0)) & 15;
    this.up = above || (this.up && level > this.limit - 6) ? this.up + 1 : 0;
    this.quiet = level < this.limit - 6 ? this.quiet + 1 : 0;
    this.pending.push(level);
    if (!this.speech) {
      if (this.pending.length > 5) this.background(this.pending.shift()!);
      // Three of the last four, once the room has been heard for a moment.
      if ([7, 11, 13, 14, 15].includes(this.recent) && this.heard > 30) {
        this.speech = true;
        this.longest = this.since = this.nonstop = 0;
      }
      return;
    }
    this.since++;
    this.longest = Math.max(this.longest, this.up);
    this.nonstop = this.quiet >= 15 ? 0 : this.nonstop + 1;
    // Nobody talks this long without a breath, so this is the room.
    if (this.nonstop > BREATH && threshold === null) {
      this.idle.set(this.past);
      this.follow();
      this.speech = false;
      return;
    }
    const over = this.quiet * 10 >= hang || this.loud;
    // Keys, clicks and drum hits never last as long as a vowel.
    const noise = this.longest < VOWEL && (over || this.since >= PROOF);
    if (noise) for (const x of this.pending) this.background(x);
    if (noise || this.longest >= VOWEL) this.pending.length = 0;
    if (noise || over) this.speech = false;
  }
  process(input: Float32Array | undefined, output: Float32Array) {
    const step = 1 / (this.rate * FADE);
    for (let i = 0; i < output.length; i++) {
      const x = input?.[i] ?? 0;
      const y = this.low.next(this.high.next(x));
      this.power += y * y;
      if (++this.filled === this.size) {
        // Mic level also decides how easily it opens.
        this.frame(db((this.power / this.size) * this.settings.gain ** 2));
        this.power = this.filled = 0;
      }
      if (this.lease > 0) this.lease--;
      else if (this.allowed !== "off") this.cut();
      if (this.tail > 0) this.tail--;
      const goal = this.open || this.tail > 0 ? 1 : 0;
      this.gain += Math.max(-step, Math.min(step, goal - this.gain));
      const late = this.delay[this.head];
      this.delay[this.head] = x;
      this.head = (this.head + 1) % this.delay.length;
      output[i] = Math.max(
        -1,
        Math.min(1, late * this.gain * this.settings.gain),
      );
    }
  }
}
