// Scoring is linear between these events. All times below are in mixer
// frames, so an 87 BPM deck at double speed shares its partner's clock.
export const rushSeconds = 1.5;
export const travelCost = 0.2;

export class SnapSchedule {
  frames = Infinity;
  // Rate of change of the current winner's cost per mixer frame.
  rate = 0;

  before(t: number) {
    if (t >= 0 && t < this.frames) this.frames = t;
  }

  crossing(a: number, b: number, rateA: number, rateB: number) {
    if (rateA !== rateB) this.before((b - a) / (rateA - rateB));
  }

  // The cue can expire or become too close for the DJ to confirm.
  cue(distance: number, speed: number, hz: number) {
    this.before((distance - 1) / speed);
    this.before(distance / speed - rushSeconds * hz);
  }

  // When both decks roll the distances shrink together. When only the
  // reference rolls, either the absolute distance or the tie can flip.
  candidate(
    rolling: boolean,
    beat: number,
    lead: number,
    follow: number,
    offset: number,
    previous: number | undefined,
  ) {
    if (rolling) return (-2 * travelCost) / beat;
    this.before((lead - follow) * beat);
    this.before(-offset);
    if (previous != null) {
      const middle = (offset + previous) * 0.5;
      this.before(-beat * 0.5 - middle);
      this.before(beat * 0.5 - middle);
    }
    return ((lead > follow ? -1 : 1) - travelCost) / beat;
  }
}
