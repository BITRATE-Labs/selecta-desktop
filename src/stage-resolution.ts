/** Backing pixels only. The venue layout and its packed UVs stay in source pixels. */
export function monitorSize(
  w: number,
  h: number,
  width: number,
  height: number,
  dpr: number,
  quality = 1,
) {
  const scale = Math.min(
    1,
    Math.min(width / w, height / h) * Math.min(1.5, dpr),
  );
  return [
    Math.max(1, Math.round(w * scale * quality)),
    Math.max(1, Math.round(h * scale * quality)),
  ] as const;
}

export type PreviewStats = {
  rate: number;
  gap: number;
  scale: number;
  /** Live shaders have no graphics card, so the drawn show stands in. */
  standIn?: boolean;
  /** Why the DJ's own logo is not on, in words. */
  logoFault?: string;
  /** A green screen has none either, so the backdrop shows. */
  keyMissing?: boolean;
};

// An iframe can redraw at 60 Hz while a clip is stuck. Track actual copies
// separately. Only sustained missed redraws justify shrinking the backing store.
export class PreviewPerformance {
  private target: number;
  private start?: number;
  private frames = 0;
  private gap = 0;
  private slow = 0;
  private healthy = 0;
  private paint = 0;
  private clips = new WeakMap<
    object,
    { key: number; since: number; paint: number }
  >();
  scale = 1;
  constructor(target: number) {
    this.target = target;
  }
  setRate(target: number) {
    if (target === this.target) return;
    this.target = target;
    this.reset();
  }
  reset() {
    this.start = undefined;
    this.frames = this.gap = this.slow = this.healthy = 0;
    this.scale = 1;
    this.clips = new WeakMap();
  }
  picture(video: object, key: number, t: number) {
    const last = this.clips.get(video);
    if (last?.paint === this.paint) return;
    if (!last || last.paint !== this.paint - 1) {
      this.clips.set(video, { key, since: t, paint: this.paint });
      return;
    }
    this.gap = Math.max(this.gap, t - last.since);
    last.paint = this.paint;
    if (last.key !== key) {
      last.key = key;
      last.since = t;
    }
  }
  tick(t: number): PreviewStats | undefined {
    this.paint++;
    this.start ??= t;
    const elapsed = t - this.start;
    if (elapsed < 2000) {
      this.frames++;
      return;
    }
    const rate = Math.round((this.frames * 1000) / elapsed);
    this.slow = rate < this.target * 0.85 ? this.slow + 1 : 0;
    this.healthy = rate >= this.target * 0.97 ? this.healthy + 1 : 0;
    if (this.slow >= 2 || this.healthy >= 5) {
      this.scale = Math.min(
        1,
        Math.max(0.5, this.scale + (this.slow ? -0.25 : 0.25)),
      );
      this.slow = this.healthy = 0;
    }
    const stats = { rate, gap: Math.round(this.gap), scale: this.scale };
    this.start = t;
    this.frames = 1;
    this.gap = 0;
    return stats;
  }
}
