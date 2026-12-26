// Reads the mix the way a DJ hears it: which deck is coming in, when its drop
// will land, and what just happened. It only promises what the room will hear.
// No browser APIs: Tests/shader-mix.mjs runs it with made-up mixes.
import type { DeckMusic, Music } from "../stage-music";
import { landingsOf } from "./signals.ts";
import { apart, tintOf } from "./tint.ts";

export type Moment = "" | "drop" | "double" | "swap" | "cut" | "gone";
/** What the listener knows from the sound itself. */
type Ears = {
  /** Bass now, and over the last beats. */
  low: number;
  mean: number;
  dropped: boolean;
  sinceDrop: number;
};

const fresh = () => ({
  ...{ id: "", rev: -1, beats: NaN, rate: 1 },
  /** Beats in step with the clock, and beats out of it. */
  ...{ steady: 0, off: 0 },
  /** Beats it has been in the room, and beats since anything came from it. */
  ...{ room: 0, shut: 99 },
  ...{ top: 0, loudAt: -99, low: 1, upAt: -99, downAt: -99 },
  /** Its level over the last beats, and that without the fader. */
  ...{ loud: 0, gain: 0 },
  /** Came in over another deck, and its drop is still ahead. */
  intro: true,
  /** Had the colours since it came in. */
  owned: false,
  /** The landing that is over, and whether this waveform was wrong. */
  ...{ done: NaN, wrong: false },
  /** Beats to its next landing, now and one picture ago. */
  ...{ left: NaN, before: NaN, next: NaN },
  /** Beats of a loop roll so far, and where the track would be without it. */
  ...{ roll: 0, ghost: 0, span: 0 },
});
type Deck = ReturnType<typeof fresh>;
const near = (left: number) => left > -0.9 && left < 0.5;

/** Whether the bass grows by half at a beat: enough to believe a drop mark. */
export function rises(bins: Uint8Array, perBeat: number, at: number) {
  const mean = (from: number) => {
    let sum = 0,
      n = 0;
    const start = Math.max(0, Math.round(from));
    for (let i = start; i < from + 8 * perBeat && i * 4 < bins.length; i++, n++)
      sum += (bins[i * 4 + 1] / 255) ** 2;
    return n ? sum / n : 0;
  };
  return mean(at) > 1.5 * mean(at - 8 * perBeat);
}
/** The next landing in beats from the grid, or NaN. A loop never reaches it. */
export function nextLanding(d: DeckMusic, over = NaN) {
  const v = d.v;
  if (!d.on || !v?.bins || v.bins.length < 8 || v.hasGrid === false) return NaN;
  const perBin = v.length / (v.bins.length >> 2);
  const ahead = (b: number) => b > d.beats - 1 && b !== over;
  let next = landingsOf(v.bins, v.beat / perBin, v.grid / perBin).find(ahead);
  // The DJ's own mark counts where the waveform is too even to tell.
  const mark = Math.round((v.drop - v.grid) / v.beat);
  if (
    v.drop > 0 &&
    ahead(mark) &&
    !(next! < mark + 16) &&
    rises(v.bins, v.beat / perBin, v.drop / perBin)
  )
    next = mark;
  return next === undefined ||
    (d.looping && v.grid + next * v.beat >= v.loop_out)
    ? NaN
    : next;
}
/** The loudest moment and the mean bass of some beats, from the waveform. */
function heardIn(d: DeckMusic, from: number, beats = 8) {
  const v = d.v;
  // Without a waveform it is as it was.
  if (!d.on || !v?.bins?.length) return { top: 0.5, low: 0.5 };
  const perBin = v.length / (v.bins.length >> 2),
    at = (b: number) => Math.round((v.grid + b * v.beat) / perBin),
    end = Math.min(v.bins.length >> 2, at(from + beats));
  let [top, low, n] = [0, 0, 0];
  for (let i = Math.max(0, at(from)); i < end; i++, n++) {
    top = Math.max(top, (v.bins[i * 4] / 255) ** 2);
    low += (v.bins[i * 4 + 1] / 255) ** 2;
  }
  return { top, low: n ? low / n : 0 };
}
/** Whether the bass of this deck reaches the room. */
export const bassIn = (d?: DeckMusic) =>
  (d?.v?.low ?? 1) > 0.5 && ((d?.v?.parts ?? 31) & 12) !== 0;

export function mixer() {
  const decks: Deck[] = [];
  let clock = 0,
    owner = -1,
    out: { i: number; id: string } | undefined,
    /** A landing, on its deck's own grid, and how far out it began. */
    plan: { i: number; at: number; from: number } | undefined,
    falling = 0,
    pairUntil = -1,
    /** The decks of a double, left and right, and when they last were one. */
    seats: number[] = [],
    /** The side that keeps its colours. The other one has to differ. */
    first = 0,
    seatedAt = -99,
    slow = 1;
  const s = {
    /** Two decks are in the room: their drops are called here. */
    company: false,
    /** The deck coming in, or -1, and how much of the mix it is. */
    ...{ into: -1, share: 0 },
    /** Beats to a landing the room will hear, from 8 down, and whose. */
    ...{ due: 99, dueDeck: -1 },
    /** Seconds to the drop of a track that is coming in, or 99. */
    dueSec: 99,
    /** How far its scene has opened. It falls back if the drop is called off. */
    grow: 0,
    /** The lead deck came in over another and has not dropped yet. */
    intro: false,
    /** How hard that drop will hit, or the last one did: 1 when the bass comes
     * back, less when another deck's bass was there all along. */
    punch: 1,
    /** Every fader is down, and the drop is still on its way. */
    hush: false,
    /** Another deck in the room drops on the same beat as that one. */
    twin: false,
    /** Beats to that, however late it became true. */
    twinDue: 99,
    /** The deck that dropped was on its way in. */
    entered: false,
    /** Another deck's bass plays on through the landing. */
    running: false,
    moment: "" as Moment,
    moments: 0,
    momentDeck: -1,
    /** Two linear colours of the room's track, then two of the one coming. */
    tints: new Float32Array([...tintOf(0), ...tintOf(1)]),
    /** 1 from a double drop until one of its tracks has left. */
    pair: 0,
    /** Which of the two is louder this moment: 1 is all left, -1 all right. */
    lean: 0,
    /** Two colours for the left track of a double, and two for the right. */
    sides: new Float32Array([...tintOf(0), ...tintOf(1)]),
  };

  /** Gives each track of a double a side, which it keeps to the end. */
  function seat(list: number[]) {
    if (clock - seatedAt > 16 && !s.pair) seats = [];
    const stay = seats.findIndex((i) => list.includes(i));
    if (stay < 0) {
      seats = list.slice(0, 2);
      first = 0;
    } else if (!list.includes(seats[1 - stay])) {
      // A third track takes the place of one of them. The other stays as it is.
      seats[1 - stay] = list.find((i) => i !== seats[stay])!;
      first = stay;
    }
    // Nobody has seen the sides yet, so they need no time to change.
    if (clock - seatedAt > 16 && !s.pair) s.sides.fill(NaN);
    seatedAt = clock;
  }

  function say(kind: Moment, deck: number) {
    s.moment = kind;
    s.moments++;
    s.momentDeck = deck;
  }
  /** Hands the colours over, in `beats`. 0 is on the spot. */
  function hand(m: Music, to: number, beats: number) {
    if (to < 0 || to === owner) return;
    const was = m.decks[owner]?.v;
    if (was && decks[owner].room > 0) out = { i: owner, id: was.id };
    if (out?.i === to) out = undefined;
    // Start from what is on screen now.
    for (let i = 0; i < 6; i++)
      s.tints[i] += (s.tints[i + 6] - s.tints[i]) * s.share;
    s.share = 0;
    owner = to;
    s.into = -1;
    decks[to].owned = true;
    slow = beats;
  }
  /** Calls the wind-up off. It closes again over two beats. */
  function call() {
    if (plan) falling = s.grow / 2;
    plan = undefined;
  }

  return {
    state: s,
    /** Once per picture. Returns true on the frame a landing is heard. */
    frame(ms: number, m: Music, ears: Ears): boolean {
      const bpm = m.decks[m.lead]?.v?.bpm || 120,
        beats = m.playing ? (ms * bpm) / 60000 : 0;
      clock += beats;
      while (decks.length < m.count) decks.push(fresh());
      decks.length = m.count;
      const audible = (i: number) => {
        const d = m.decks[i];
        if (d.on) return d.audible;
        // Without a beat grid stage-music does not weigh a deck.
        return m.playing && d.v?.playing ? Math.min(1, d.v.level * 14) : 0;
      };
      const weigh = (i: number) =>
        m.decks[i].on
          ? m.decks[i].presence
          : audible(i) * Math.sqrt(m.decks[i].v?.level ?? 0);

      for (let i = 0; i < m.count; i++) {
        const d = m.decks[i],
          v = d.v;
        let k = decks[i];
        if ((v?.id ?? "") !== k.id || (v && v.rev !== k.rev)) {
          if (plan?.i === i) call();
          k = decks[i] = fresh();
          k.id = v?.id ?? "";
          k.rev = v?.rev ?? -1;
        }
        if (!v?.id) continue;
        // In step: it moves as its tempo says, no jump, jog, brake or reverse.
        const expect = (ms * v.bpm) / 60000;
        // A roll of a beat or less into the drop holds the wind-up a while.
        const roll =
          d.looping &&
          d.loopBeats < 1.01 &&
          plan?.i === i &&
          (k.roll ? k.roll < 8 : k.left < 8);
        if (roll && !k.roll) k.ghost = k.beats;
        k.ghost += expect;
        // Let go, it may catch up with where it would have been.
        if (!roll && k.roll && Math.abs(d.beats - k.ghost) < 0.25)
          k.beats = d.beats - expect;
        k.roll = roll ? k.roll + expect : 0;
        let moved = d.beats - k.beats;
        // It may have gone round once more just before it was let go.
        if (moved < 0) moved += d.looping ? d.loopBeats : k.span;
        k.span = roll ? d.loopBeats : 0;
        k.beats = d.beats;
        if (!d.on || !v.playing || !(Math.abs(moved - expect) < 0.25)) {
          k.steady = 0;
          k.off = 99;
          k.rate = 1;
          k.done = NaN;
        } else if (expect > 0) {
          k.rate += (moved / expect - k.rate) * (1 - Math.exp(-ms / 150));
          const nominal = (v.bpm * v.beat) / 2.88e6;
          const [speed, slack] =
            v.speed === undefined ? [k.rate, 0.25] : [v.speed / nominal, 0.08];
          if (Math.abs(speed - 1) < slack) {
            k.steady += expect;
            k.off = 0;
          } else {
            k.steady = 0;
            k.off += expect;
          }
          if (v.speed !== undefined && speed > 0) k.rate = speed;
        }
        // In the room. A quiet bar in the track is not a fader pulled back.
        const raw = v.raw ?? v.level;
        if (m.playing && v.playing && raw > 0.025) k.shut = 0;
        else if (!v.playing || !v.bins || d.peak > 0.12) k.shut += beats;
        if (k.shut >= 1) {
          k.room = 0;
          k.intro = true;
          if (i !== owner) k.owned = false;
        } else if (audible(i) > 0.1) {
          // The first track of a set comes in over nothing.
          if (!k.room && !decks.some((o, j) => j !== i && o.room > 0))
            k.intro = false;
          k.room += beats || 1e-6;
        }
        k.top = Math.max(raw, k.top * Math.exp(-beats / 8));
        k.loud = Math.max(raw, k.loud * Math.exp(-beats / 3));
        k.gain = k.loud / Math.max(0.02, heardIn(d, d.beats - 3, 3.2).top);
        if (raw > k.top / 2) k.loudAt = clock;
        const low = (v.parts ?? 31) & 12 ? (v.low ?? 1) : 0;
        if (k.low <= 0.7 && low > 0.7 && k.room) k.upAt = clock;
        if (k.low >= 0.5 && low < 0.5) k.downAt = clock;
        // Between the two marks it has not made up its mind.
        if (low > 0.7 || low < 0.5) k.low = low;
        k.before = k.left;
        k.next = k.roll ? plan!.at : nextLanding(d, k.done);
        k.left = k.next - (k.roll ? k.ghost : d.beats);
      }
      s.due = s.dueSec = 99;
      s.dueDeck = -1;
      // Everything pulled out just before the drop: the count goes on.
      const held = plan && decks[plan.i];
      s.hush =
        !!held &&
        held.left > 0 &&
        held.left <= 8 &&
        held.off === 0 &&
        m.decks.every(({ v }) => !((v?.raw ?? v?.level ?? 0) > 0.025));
      if (s.hush) {
        held!.shut = 0;
        s.due = held!.left;
        s.dueDeck = plan!.i;
        s.punch = 1;
        return false;
      }
      s.twin = false;
      if (!m.playing) return false;
      if (owner >= m.count || owner < 0) owner = m.lead;
      if (owner < 0) return false;
      if (decks[owner].room) decks[owner].owned = true;

      // Who is coming in: the nearest drop first, then the newest.
      const inside = decks.map((_, i) => i).filter((i) => decks[i].room >= 1);
      const order = (i: number) =>
        (Number.isNaN(decks[i].left) ? 999 : decks[i].left) +
        Math.min(decks[i].room, 9999) * 1e-5;
      const nearest = (list: number[]) =>
        list.length ? list.reduce((a, b) => (order(b) < order(a) ? b : a)) : -1;
      s.into = nearest(inside.filter((i) => i !== owner && !decks[i].owned));
      s.company = inside.length > 1;

      // --- The landing.
      const loudest = Math.max(...decks.map((k) => k.loud));
      /** The room can pick it out, or will when it drops. */
      const present = (i: number) => {
        const k = decks[i];
        return (
          audible(i) >= 0.5 &&
          // The level takes half a second to fall. A fader takes none.
          k.shut < 0.25 &&
          !k.wrong &&
          (k.loud >= loudest / 3 ||
            (k.left < 32 &&
              k.gain * heardIn(m.decks[i], k.next).top >= loudest / 3))
        );
      };
      const heard = (i: number) => present(i) && bassIn(m.decks[i]);
      const ahead = nearest(
        decks
          .map((_, i) => i)
          .filter((i) => {
            const k = decks[i];
            return (
              (k.room > 0 || audible(i) > 0.1) &&
              (k.intro || i !== m.lead || s.company) &&
              k.left > -0.9 &&
              k.off < 1 &&
              !k.wrong
            );
          }),
      );
      const k = decks[ahead];
      const twins =
        k && k.left > 0
          ? inside.filter(
              (i) =>
                i !== ahead &&
                Math.abs(decks[i].left - k.left) < 0.5 &&
                present(i) &&
                !decks[i].off,
            )
          : [];
      s.twin = twins.length > 0;
      s.twinDue = s.twin ? k!.left : 99;
      // The one that has the room is on the left.
      // While two are on, a third may still join, in time to be seen.
      if (s.twin && (!s.pair || k.left < 8))
        seat([ahead, ...twins].sort((a, b) => +(b === owner) - +(a === owner)));
      const others = inside.filter(
        (i) => i !== (k ? ahead : m.lead) && heard(i) && m.decks[i].calm < 0.5,
      );
      s.running = others.length > 0;
      /** How much the bass grows as `ahead` lands on top of the rest. */
      const punch = () => {
        if (!s.running) return 1;
        let [before, after] = [0, 0];
        for (const i of inside) {
          const d = m.decks[i],
            { gain, left } = decks[i];
          if (i === ahead) {
            before += bassIn(d) ? gain * heardIn(d, d.beats + left - 8).low : 0;
            after += gain * heardIn(d, d.beats + left).low;
          } else if (bassIn(d)) {
            const at = d.looping ? d.beats : d.beats + k.left;
            before += gain * heardIn(d, d.looping ? at : at - 8).low;
            after += gain * heardIn(d, at).low;
          }
        }
        const by = after / Math.max(1e-4, before);
        return Math.max(0.35, Math.min(1, 0.35 + 0.8 * (by - 0.8)));
      };
      let landed = false;
      if (
        k &&
        !k.roll &&
        ears.sinceDrop > 4 &&
        !ears.dropped &&
        k.off === 0 &&
        heard(ahead) &&
        // With bass already playing only the count can tell. Else hear it.
        (s.running
          ? k.left <= 0 && ears.mean > 0.3
          : k.left <= 0.12 && ears.low > 0.5)
      )
        landed = true;
      // The waveform promised bass, the deck was up, and none came.
      else if (
        k &&
        !k.roll &&
        k.left <= -0.8 &&
        ears.sinceDrop > 4 &&
        heard(ahead)
      )
        k.wrong = true;
      // --- The wind-up: only for a track that is coming in, and reversible.
      const p = plan && decks[plan.i];
      if (
        plan &&
        (!p?.room ||
          p.off >= 1 ||
          p.wrong ||
          p.next !== plan.at ||
          (p.left <= -0.85 && !p.roll))
      )
        call();
      // Over two decks with their bass in, nobody can say whose drop it will
      // be: it still lands, but nothing opens for it.
      if (
        !plan &&
        k?.intro &&
        k.room >= 1 &&
        k.steady >= 4 &&
        !landed &&
        others.length < 2 &&
        present(ahead)
      ) {
        const quiet =
          ahead === owner || !decks[owner].room || m.decks[owner].calm > 0.5;
        const line = Math.ceil(k.left / 4) < Math.ceil(k.before / 4);
        if (line && k.left > 3.5 && k.left <= (quiet ? 32 : 16))
          plan = { i: ahead, at: k.next, from: k.left };
      }
      if (plan) {
        const { left, off } = decks[plan.i];
        const to = 0.05 + 0.3 * (1 - Math.max(0, left) / plan.from) ** 1.4;
        if (!off) s.grow += (to - s.grow) * (1 - Math.exp(-beats / 0.7));
      } else s.grow = Math.max(0, s.grow - falling * beats);

      // With its scene open and only its bass still cut, the wind-up runs, for
      // the bass may be swapped on the beat. The screen waits to go black.
      const ready = !!k && heard(ahead);
      const sure =
        k &&
        k.room >= 1 &&
        k.steady >= 1 &&
        (!k.roll || k.left > 0) &&
        (ready || (plan?.i === ahead && k.left > 0 && present(ahead)));
      // Right behind another drop it will not count, so nothing winds up for it.
      const room = ears.sinceDrop + k?.left > 4;
      if (sure && room && k.left <= 8 && !landed) {
        s.due = k.left;
        s.dueDeck = ahead;
        s.punch = punch();
        if (!ready && s.running) s.punch = Math.min(s.punch, 0.5);
      }
      if (k?.intro && k.room && k.left > 0)
        s.dueSec = Math.min(
          99,
          (k.left * 60) / (m.decks[ahead].v!.bpm * Math.max(0.1, k.rate)),
        );

      // --- What just happened.
      if (landed || ears.dropped) {
        const who =
          landed || (k && near(k.left) && heard(ahead)) ? ahead : m.lead;
        const both = inside.filter(
          (i) =>
            i !== who &&
            Math.abs(decks[i].left) < 0.5 &&
            heard(i) &&
            !decks[i].off,
        );
        // Two at once only counts when the first is a landing as well.
        const twice = both.length > 0 && Math.abs(decks[who].left) < 0.9;
        s.punch = landed && !twice ? punch() : 1;
        s.entered = decks[who].intro;
        say(twice ? "double" : "drop", who);
        for (const o of decks) if (near(o.left)) o.done = o.next;
        hand(m, who, 0);
        decks[who].intro = false;
        for (const i of both) decks[i].intro = false;
        if (twice) {
          pairUntil = clock + 256;
          seat([who, ...both]);
          const i = seats.find((i) => i !== who)!;
          out = { i, id: decks[i].id };
          if (!s.pair) s.lean = 0;
          s.pair = 1;
        }
        plan = undefined;
        s.grow = 0;
        s.due = s.dueSec = 99;
        s.dueDeck = -1;
      } else {
        const a = decks[owner],
          loud = nearest(
            decks
              .map((_, i) => i)
              .filter(
                (i) =>
                  i !== owner &&
                  m.decks[i].v?.playing &&
                  (m.decks[i].v!.raw ?? m.decks[i].v!.level) > 0.05 &&
                  audible(i) > 0.5,
              ),
          ),
          soon = k && k.left < 4;
        const into = decks[s.into];
        if (
          loud >= 0 &&
          a.owned &&
          a.shut >= 0.25 &&
          a.shut < 1 &&
          clock - a.loudAt - a.shut < 0.75 &&
          !soon
        ) {
          hand(m, loud, 0);
          out = undefined;
          say("cut", loud);
        } else if (a.shut >= 1 && inside.length) {
          const to = s.into >= 0 ? s.into : nearest(inside);
          hand(m, to, 4);
          out = undefined;
          if (a.owned) say("gone", to);
        } else if (
          into &&
          clock - into.upAt < 4 &&
          (clock - a.downAt < 4 || a.shut > 0.25) &&
          !(into.left > 0 && into.left < 4)
        ) {
          into.upAt = -99;
          const to = s.into;
          hand(m, to, 1);
          say("swap", to);
        } else if (out) {
          const o = decks[out.i];
          if (!o || o.id !== out.id || o.shut >= 1) {
            out = undefined;
            pairUntil = -1;
            if (inside.length) say("gone", owner);
          }
        }
      }
      s.intro = !!decks[m.lead]?.intro;

      // --- Colours.
      const paired =
          clock < pairUntil &&
          !!out &&
          seats.includes(out.i) &&
          seats.includes(owner),
        // The two of a double keep their own sides instead of mixing.
        other = paired ? -1 : s.into;
      s.pair = paired ? 1 : Math.max(0, s.pair - beats / 4);
      const [w, own] = other < 0 ? [0, 1] : [weigh(other), weigh(owner)];
      const share = w / Math.max(1e-4, w + own);
      s.share += (share - s.share) * (1 - Math.exp(-beats));
      if (s.share < 0.002) s.share = 0;
      const ease = (at: number, i: number, over: number) => {
        const v = m.decks[i]?.v;
        if (!v?.id) return;
        const by = over ? 1 - Math.exp((-3 * beats) / over) : 1;
        (v.tints ?? tintOf(i, v.key)).forEach(
          (x, n) => (s.tints[at + n] += (x - s.tints[at + n]) * by),
        );
      };
      ease(0, owner, slow);
      if (other >= 0) ease(6, other, s.share < 0.01 ? 0 : 1);
      if (!seats.length || !seats.every((i) => m.decks[i]?.v?.id))
        return landed;
      const pair = seats.map((i) => m.decks[i]),
        [one, two] = [first, 1 - first];
      const mine = pair[one].v!.tints ?? tintOf(seats[one], pair[one].v!.key);
      const by = Number.isNaN(s.sides[0]) ? 1 : 1 - Math.exp(-2 * beats);
      const set = (side: number, list: number[]) =>
        list.forEach((x, n) => {
          const at = side * 6 + n;
          s.sides[at] = by === 1 ? x : s.sides[at] + (x - s.sides[at]) * by;
        });
      set(one, mine);
      set(two, apart(mine, pair[two].v!.tints, seats[two], pair[two].v!.key));
      // Their basses push the seam about, as they trade the room.
      const [a, b] = pair.map((d, n) => {
        const { top, low } = heardIn(d, d.beats, 0.3);
        return weigh(seats[n]) * (top * 0.3 + (bassIn(d) ? low : 0) + 0.02);
      });
      const to = (a - b) / Math.max(1e-4, a + b);
      // Two full tracks are close to even, so small differences count.
      const far = Math.sign(to) * Math.abs(to) ** 0.6;
      s.lean += (far - s.lean) * (1 - Math.exp(-2.5 * beats));
      return landed;
    },
  };
}
