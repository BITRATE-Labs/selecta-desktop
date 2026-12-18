import type { Board, Snapshot } from "./api";

// The scrolling display and peak meters follow their own clock. The desk
// still needs every cue, button, beat and control change, plus occasional
// position refreshes for countdowns and accessibility values.
const hz = 48000;
function panel(board?: Board) {
  if (!board) return;
  return {
    ...board,
    beat_fx: board.beat_fx && { ...board.beat_fx, elapsed: 0 },
    decks: board.decks.map((d) =>
      d.playing || d.holding
        ? {
            ...d,
            pos: [
              Math.floor(((d.pos - d.marks.grid) * d.marks.bpm) / (60 * hz)),
              Math.floor(d.pos / hz),
              Math.floor((d.length - d.pos) / hz),
            ],
          }
        : d,
    ),
  };
}
export class DeskRefresh {
  private signature = "";
  private last = -Infinity;
  private focus: unknown;
  update(x: Snapshot, now: number, focus: unknown) {
    const { record, view } = x;
    const timeDependent =
      !!record ||
      view.board.decks.some((d) => d.playing || d.holding || d.jog?.frames) ||
      !!view.board.sampler?.mask ||
      x.audition != null;
    // A recording is immutable. At a parked frame both the measured values
    // and last displayed controls are identical, even if a deck was playing.
    // Still react to changes outside the recording (audio, import, settings).
    const next = x.review
      ? JSON.stringify({
          ...x,
          token: 0,
          view: undefined,
          review: [
            x.review.key,
            x.review.cursor,
            x.review.playing,
            x.review.seeks,
          ],
        })
      : JSON.stringify({
          ...x,
          token: 0,
          // A cue row only shows Listen or Stop. The sampler uses the position.
          audition: x.cue_preview != null ? true : x.audition,
          wait: null,
          drop: null,
          view: { phones: view.phones, board: panel(view.board) },
          plan: panel(x.plan),
          record: record && [
            Math.floor(record[0] / hz),
            record[1],
            record[2],
            record[3],
            record[4] >= 2 * hz,
          ],
        });
    if (
      this.signature === next &&
      focus === this.focus &&
      (x.review || !timeDependent || now - this.last < 115)
    )
      return false;
    this.focus = focus;
    this.last = now;
    this.signature = next;
    return true;
  }
}
