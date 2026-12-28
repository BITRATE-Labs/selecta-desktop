import type { Board, Side } from "./api";
import { onMaster } from "./silence-rule.ts";

// Follow the routing controls. A quiet bar, a beat between two samples and
// crossfading between open decks are all part of the same stretch of music.
export function mixPlaying(board: Board, line: (side: Side) => boolean) {
  const { sampler } = board;
  return (
    !!(sampler?.mask && sampler.level > 0 && board.master > 0) ||
    board.decks.some((_, side) => onMaster(board, side, line))
  );
}

export class SpeakerReminder {
  private playing = false;
  private dismissedUntil = 0;
  private visible = false;

  update(playing: boolean, muted: boolean, now: number) {
    if (!muted) this.dismissedUntil = 0;
    if (!playing || !muted) this.visible = false;
    else if (!this.playing) this.visible = now >= this.dismissedUntil;
    this.playing = playing;
    return this.visible;
  }

  dismiss(now: number) {
    this.visible = false;
    this.dismissedUntil = now + 5 * 60 * 1000;
  }
}
