import type { Board, Loading, Snapshot } from "./api";

// The scrolling display and peak meters follow their own clock. The desk
// still needs every cue, button, beat and control change, plus occasional
// position refreshes for countdowns and accessibility values.
const hz = 48000;
function panel(board?: Board, sounding = board) {
  if (!board) return;
  return {
    ...board,
    beat_fx: board.beat_fx && { ...board.beat_fx, elapsed: 0 },
    // A deck about to stop still moves in the plan.
    decks: board.decks.map((d, i) =>
      d.playing || d.holding || sounding?.decks[i].playing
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
// Don't redraw the desk for every byte or ping. Keep the transition to
// fully buffered in the signature, even if the last transfer already ended.
function membership(room: Snapshot["room"]) {
  const group = room?.group;
  const still = (d: Loading | null) =>
    d && {
      ...d,
      available: 0,
      available_ranges: 0,
      focus: 0,
      prepared: d.pages > 0 && d.prepared === d.pages,
    };
  return (
    room && {
      ...room,
      rtt_ms: 0,
      arriving: room.arriving?.map(still),
      group: group && {
        ...group,
        received: 0,
        sent: 0,
        buffer_ms: 0,
        correction: 0,
        // RoomPointers moves them by itself.
        pointers: undefined,
        people: group.people.map((p) => ({ ...p, rtt_ms: 0 })),
        decks: group.decks.map(still),
      },
    }
  );
}
function transferring(room: Snapshot["room"]) {
  const group = room?.group;
  return (
    room?.arriving?.some(Boolean) ||
    group?.transfers?.length ||
    group?.decks.some(
      (d) =>
        d && (d.waiting || d.pending_seek || !d.pages || d.prepared < d.pages),
    )
  );
}
function refreshInterval(x: Snapshot) {
  if (x.review) return Infinity;
  const { record, view, room } = x;
  if (
    !!record ||
    transferring(room) ||
    view.board.decks.some((d) => d.playing || d.holding || d.jog?.frames) ||
    !!view.board.sampler?.mask ||
    x.audition != null
  )
    return 115;
  // Even parked rooms show connection statistics. The signature above
  // still publishes changes to controls, membership and errors immediately.
  return room?.group ? 1000 : Infinity;
}

export class DeskRefresh {
  private signature = "";
  private last = -Infinity;
  private focus: unknown;
  update(x: Snapshot, now: number, focus: unknown) {
    // An open mic never reads the same twice. MicMeter draws it by itself.
    const audio = { ...x.audio, mic_peak: 0 };
    const { record, view } = x;
    // At a parked frame the recorded values and controls stay the same.
    // The reader can still run out of audio, recover or report an error.
    const next = x.review
      ? JSON.stringify({
          ...x,
          audio,
          token: 0,
          view: undefined,
          review: [
            x.review.key,
            x.review.cursor,
            x.review.playing,
            x.review.seeks,
            x.review.buffering,
            x.review.playback_issue,
            x.review.timeline_loading,
          ],
        })
      : JSON.stringify({
          ...x,
          audio,
          token: 0,
          room: membership(x.room),
          // A cue row only shows Listen or Stop. The sampler uses the position.
          audition: x.cue_preview != null ? true : x.audition,
          wait: null,
          drop: null,
          view: { phones: view.phones, board: panel(view.board) },
          plan: panel(x.plan, view.board),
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
      now - this.last < refreshInterval(x)
    )
      return false;
    this.focus = focus;
    this.last = now;
    this.signature = next;
    return true;
  }
}
