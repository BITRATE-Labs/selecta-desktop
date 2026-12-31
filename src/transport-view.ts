// All positions are mixer frames. This read-only projection never starts,
// quantizes, seeks or otherwise alters a deck.
import type { DeckSlots, Levels } from "./api";

export type Head = {
  id: string;
  rev: number;
  pos: number;
  speed: number;
  remaining: number;
  /** Mixer frames until a stop that the desk has planned. */
  stops?: number;
  loop_in: number;
  loop_out: number;
  starts: number;
};
export type Motion = {
  at: number;
  review?: boolean;
  seeks?: number;
  decks: DeckSlots<Head>;
  levels: Levels;
  /** Sound load in percent, now and its recent worst. */
  load?: [now: number, worst: number];
};
export type Anchor = Motion & {
  when: number;
  history?: number[];
  /** How long after `when` the display may still guess. */
  reach?: number;
};
export const framesPerMs = 48;
export const horizon = 180;
export const now = () => performance.timeOrigin + performance.now();

/** When the desk read its clock for a reply, or nothing if that is too vague
 *  to place the music. A busy window can read a prompt answer very late. That
 *  answer is still good, and dropping it would stop the display while the music
 *  plays, so only the desk's own time counts when the browser knows it. */
export function readingTime(started: number, ended: number, answer?: number) {
  const took = answer ?? ended - started;
  return took > 65 ? undefined : started + took / 2;
}

/** A window that reads each report late also gets the next one late, so a report
 *  has to carry the display for longer. A prompt window keeps the short limit,
 *  and a single long freeze is forgotten over the next few dozen reports. */
export function reachAfter(prev: Anchor | undefined, delay: number) {
  const kept = ((prev?.reach ?? horizon) - horizon) * 0.95;
  return horizon + Math.min(800, Math.max(kept, 2 * delay));
}

// A device callback delivers a whole block at a time. Align successive reports
// to the exact count of frames consumed. Slowly correct clock error without
// making a variable IPC round trip visible as uneven movement.
export function anchor(
  prev: Anchor | undefined,
  packet: Motion,
  midpoint: number,
  reach = horizon,
): Anchor {
  if (prev && (packet.review !== prev.review || packet.seeks !== prev.seeks))
    prev = undefined;
  let when = midpoint;
  if (prev && packet.at >= prev.at) {
    const dt = packet.at - prev.at;
    const expected = prev.when + dt / framesPerMs;
    const err = midpoint - expected;
    if (dt === 0 ? err <= horizon : Math.abs(err) < horizon * 0.75) {
      when =
        dt === 0
          ? prev.when
          : expected + Math.max(-0.48, Math.min(0.48, err * 0.1));
      // A delayed animation timestamp can predate several mixer reports.
      // Retain continuous history per deck, checking even repeated mixer
      // frames because controls can seek while the audio clock is parked.
      const history = packet.decks.map((d, i) => {
        const p = prev.decks[i];
        return d.speed &&
          d.speed === p.speed &&
          p.id === d.id &&
          p.rev === d.rev &&
          p.starts === d.starts &&
          p.loop_in === d.loop_in &&
          p.loop_out === d.loop_out &&
          !p.remaining &&
          !d.remaining &&
          Math.abs(p.pos + p.speed * dt - d.pos) < 1
          ? Math.min(horizon, (prev.history?.[i] ?? 0) + dt / framesPerMs)
          : 0;
      });
      return { ...packet, when, history, reach };
    }
  }
  return { ...packet, when, reach };
}
export function position(
  h: Head,
  elapsed: number,
  length: number,
  history = 0,
  reach = horizon,
) {
  const max = Math.min(
    h.remaining || Infinity,
    h.stops ?? Infinity,
    reach * framesPerMs,
  );
  const frames = Math.min(Math.max(-history, elapsed) * framesPerMs, max);
  let p = h.pos + h.speed * frames;
  if (h.speed > 0 && h.loop_out > h.loop_in && p >= h.loop_out)
    p = h.loop_in + ((p - h.loop_in) % (h.loop_out - h.loop_in));
  return Math.max(0, Math.min(p, length));
}
export type WaveId = {
  side: number;
  id: string;
  rev: number;
  length: number;
  pos: number;
  fixed: boolean;
};
export function atScreen(frame: Anchor | undefined, wave: WaveId, t: number) {
  const h = frame?.decks[wave.side];
  return frame && h && !wave.fixed && h.id === wave.id && h.rev === wave.rev
    ? position(
        h,
        t - frame.when,
        wave.length,
        frame.history?.[wave.side],
        frame.reach,
      )
    : wave.pos;
}

export function reviewFrame(
  frame: Anchor | undefined,
  t: number,
  observed: number,
  total: number,
) {
  if (!frame?.review) return frame?.review === false ? frame.at : observed;
  const delta = Math.max(0, Math.min(frame.reach ?? horizon, t - frame.when));
  return Math.min(total, frame.at + delta * framesPerMs);
}

// Event lists are sorted by recording frame and can contain several actions
// at the same sample. Do not allocate two copies of the full set every paint.
export function firstAfter(rows: readonly { at: number }[], frame: number) {
  let left = 0,
    right = rows.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (rows[mid].at <= frame) left = mid + 1;
    else right = mid;
  }
  return left;
}
