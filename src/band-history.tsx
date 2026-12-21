import { useEffect, useRef, useState } from "react";
import { HZ, type Frame } from "./api";

type Slice = { at: number; peaks: number[][] };
const stages = ["All", "Lift", "Comp", "Limit"];
const colors = ["#68afff", "#ffae68", "#e9eff6"];
const names = ["Lows", "Mids", "Highs"];

export function BandHistory({ frame }: { frame: Frame }) {
  const [stage, select] = useState(0);
  const history = useRef<Slice[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const {
    at,
    levels: { band_peaks: peaks },
  } = frame;
  useEffect(() => {
    const el = canvas.current,
      ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const rows = history.current;
    const last = rows.at(-1);
    if (last && last.at > at) rows.length = 0;
    if (peaks && at !== last?.at) rows.push({ at, peaks });
    const span = 5 * HZ;
    while (rows.length && (rows[0].at < at - span || rows.length > 600))
      rows.shift();
    const w = el.width,
      h = el.height / 3;
    ctx.clearRect(0, 0, w, el.height);
    const amplitude = (v: number) => Math.min(1, Math.sqrt(v)) * h * 0.44;
    for (let i = 0; i < 3; i++) {
      const y = (i + 0.5) * h;
      ctx.fillStyle = "#32404e";
      ctx.fillRect(0, y, w, 1);
      for (let n = 0; n < rows.length; n++) {
        const row = rows[n],
          band = row.peaks[i];
        const x = w - ((at - row.at) * w) / span;
        const width = Math.max(
          1,
          Math.min(
            w * 0.025,
            ((row.at - (rows[n - 1]?.at ?? row.at)) * w) / span,
          ),
        );
        const before = amplitude(band[stage ? stage - 1 : 0]);
        const after = amplitude(band[stage || 3]);
        const common = Math.min(before, after);
        ctx.fillStyle = after > before ? "#55e6cc" : "#ff845f";
        const delta = Math.abs(after - before);
        if (delta > 0) {
          ctx.fillRect(x - width, y - common - delta, width, delta);
          ctx.fillRect(x - width, y + common, width, delta);
        }
        ctx.fillStyle = colors[i];
        ctx.fillRect(x - width, y - common, width, 2 * common);
      }
    }
  }, [at, peaks, stage]);
  return (
    <section
      className="bandHistory"
      aria-label="Dynamics over the last five seconds"
    >
      <div
        className="busChoices"
        role="group"
        aria-label="Compare signal before and after"
      >
        {stages.map((s, i) => (
          <button key={s} aria-pressed={stage === i} onClick={() => select(i)}>
            {s}
          </button>
        ))}
      </div>
      <div className="bandPlot">
        {names.map((n) => (
          <span key={n}>{n}</span>
        ))}
        <canvas
          ref={canvas}
          width={720}
          height={240}
          aria-label={
            stages[stage] + " dynamics, low, mid and high peak envelopes"
          }
        />
      </div>
      <small>
        <span>Gain</span>
        <span>Cut</span>5 s
      </small>
    </section>
  );
}
