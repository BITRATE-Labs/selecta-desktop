// All positions are mixer frames. This read-only projection never starts,
// quantizes, seeks or otherwise alters a deck.
import type { DeckSlots, Levels } from "./api";

export type Head = {
  id: string;
  rev: number;
  pos: number;
  speed: number;
  remaining: number;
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
};
export type Anchor = Motion & { when: number; history?: number[] };
export const framesPerMs = 48;
export const horizon = 180;
export const now = () => performance.timeOrigin + performance.now();

// A device callback delivers a whole block at a time. Align successive reports
// to the exact count of frames consumed. Slowly correct clock error without
// making a variable IPC round trip visible as uneven movement.
export function anchor(
  prev: Anchor | undefined,
  packet: Motion,
  midpoint: number,
): Anchor {
  if (prev && (packet.review !== prev.review || packet.seeks !== prev.seeks))
    prev = undefined;
  if (prev && packet.at === prev.at && midpoint - prev.when <= horizon)
    return { ...packet, when: prev.when, history: prev.history };
  let when = midpoint;
  if (prev && packet.at > prev.at) {
    const expected = prev.when + (packet.at - prev.at) / framesPerMs;
    const err = midpoint - expected;
    if (Math.abs(err) < horizon * 0.75) {
      when = expected + Math.max(-0.48, Math.min(0.48, err * 0.1));
      // A frame callback can be timestamped just before the latest packet.
      // Only look back into playback we observed to be continuous. Never
      // extrapolate across a seek, start, loop boundary or edit change.
      const dt = packet.at - prev.at;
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
          ? Math.min(20, dt / framesPerMs)
          : 0;
      });
      return { ...packet, when, history };
    }
  }
  return { ...packet, when };
}
export function position(
  h: Head,
  elapsed: number,
  length: number,
  history = 0,
) {
  const max = Math.min(h.remaining || Infinity, horizon * framesPerMs);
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
    ? position(h, t - frame.when, wave.length, frame.history?.[wave.side])
    : wave.pos;
}

export function reviewFrame(
  frame: Anchor | undefined,
  t: number,
  observed: number,
  total: number,
) {
  if (!frame?.review) return frame?.review === false ? frame.at : observed;
  const delta = Math.max(0, Math.min(horizon, t - frame.when));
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
