/** Counts frames that took over 50 ms, for each ten seconds of drawing. */
export class LateFrames {
  private begin = 0;
  private last = 0;
  private late = 0;
  private worst = 0;
  /** `drawing` is false for the first frame after the loop rested. */
  frame(at: number, drawing: boolean) {
    const gap = at - this.last;
    this.last = at;
    // Rested or hidden. What came before says nothing about now.
    if (!drawing || at - this.begin > 20000) {
      this.begin = at;
      this.late = this.worst = 0;
      return;
    }
    if (gap > 50) {
      this.late++;
      this.worst = Math.max(this.worst, gap);
    }
    if (at - this.begin < 10000) return;
    const { late, worst } = this;
    this.begin = at;
    this.late = this.worst = 0;
    if (late) return { late, worst: Math.round(worst) };
  }
}
// Sample on the existing transport poll. Never log deck contents or labels.
const late = 180;
type Reply = {
  /** The desk had its mixer lock taken and sent nothing to show. */
  empty?: boolean;
  /** The reply took too long to place the music, so nothing moved. */
  dropped?: boolean;
  /** How long the app took, without the wait for this window to read it. */
  answer?: number;
  /** The longest slow frame since the last reply, and the script in it. */
  frame?: { all: number; script: number };
};
export class HitchWatch {
  private previous?: number;
  private reported = -Infinity;
  private lastAlt = -Infinity;
  private gaps = 0;
  private since = 0;
  alt(at: number) {
    this.lastAlt = at;
  }
  sample(
    end: number,
    reply: number,
    watching: boolean,
    { empty = false, dropped = false, answer, frame }: Reply = {},
  ) {
    const gap = end - (this.previous ?? end);
    const unshown = empty || dropped;
    // Such a reply leaves the display where it was, so the gap goes on.
    if (!watching) this.previous = undefined;
    else if (!unshown || this.previous === undefined) this.previous = end;
    if (!watching || gap < late) return;
    if (!this.gaps) this.since = end - gap;
    if (!unshown) this.gaps++;
    if (end - this.reported < 10000) return;
    const alt = this.lastAlt >= end - gap && this.lastAlt <= end;
    // The desk never waits for its mixer lock. A long answer is the app, also
    // when it came back empty: most often something held the window's thread.
    const slow =
      answer !== undefined && (answer * 2 > gap || (dropped && !empty));
    const cause = slow
      ? "app slow to answer"
      : empty
        ? "mixer held"
        : answer === undefined
          ? ""
          : "window busy";
    const text = [
      `UI gap ${Math.round(gap)} ms`,
      `transport reply ${Math.round(reply)} ms`,
      answer !== undefined && `answered in ${Math.round(answer)} ms`,
      cause,
      frame &&
        `longest frame ${Math.round(frame.all)} ms with ${Math.round(frame.script)} ms of script`,
      this.gaps > 1 &&
        `${this.gaps} gaps in ${Math.round((end - this.since) / 1000)} s`,
      alt && "Alt during gap",
    ];
    this.reported = end;
    this.gaps = 0;
    return text.filter(Boolean).join(", ");
  }
}
