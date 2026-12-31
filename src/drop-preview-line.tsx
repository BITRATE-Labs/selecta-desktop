import { sections as songSections } from "./anatomy";
import { useLayoutEffect, useMemo, useRef } from "react";
import { clock, HZ, type PhraseMarker, type Song } from "./api";
import { Icon } from "./icons";
import { markVars } from "./indicators";
import type { Sound } from "./sample-grid";
import { Painter, type Lane } from "./wave-painter";
import { wavePoints, waveSections, sectionHint } from "./wave-markers";
import { shiftPoint } from "./drop-preview-plan";

export type Clip = Sound & {
  phrases?: PhraseMarker[];
  primary_drop?: number | null;
  has_grid?: boolean;
};

export function Line({
  title,
  rows,
  sound,
  at,
  select,
  song,
  marks,
  mixTags,
  offset,
  view,
  name,
}: {
  title: string;
  rows: PhraseMarker[];
  sound: Clip;
  at: number;
  select: (n: number) => void;
  song?: Song;
  marks: Clip["marks"];
  mixTags: Lane["mixTags"];
  offset: number;
  view: number;
  name: string;
}) {
  const { bpm, grid, cue } = marks;
  const step = (HZ * 60) / bpm;
  const points = useMemo(
    () => wavePoints(song?.mine, song?.source),
    [song?.mine, song?.source],
  );
  const data = useMemo(
    () => new Uint8Array(sound.overview.flat()),
    [sound.overview],
  );
  const before = shiftPoint(at, -1, rows),
    after = shiftPoint(at, 1, rows);
  const node = useRef<HTMLCanvasElement>(null);
  const start = at + (view - 8) * step,
    span = 32 * step;
  const sections = useMemo(
    () =>
      waveSections(rows, true, true, songSections(rows, sound.frames, step)),
    [rows, sound.frames, step],
  );
  useLayoutEffect(() => {
    const canvas = node.current!;
    const painter = new Painter(canvas);
    const draw = () => {
      painter.setup(
        {
          fixed: true,
          side: 0,
          rev: 0,
          id: sound.id,
          length: sound.frames,
          pos: start + span / 2,
          span,
          w: canvas.clientWidth,
          h: canvas.clientHeight,
          scale: devicePixelRatio,
          text: 1,
          beat: step,
          grid,
          cue,
          points,
          guide: at,
          sections,
          mixTags,
          markers: true,
          ruler: true,
          color: "#247cd8",
          waveColor: "3band",
          fitQuiet: false,
          overview: false,
          loop_in: 0,
          loop_out: 0,
        },
        data,
      );
      painter.draw(undefined, 0);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [
    at,
    sound.id,
    sound.frames,
    data,
    start,
    span,
    step,
    grid,
    cue,
    points,
    sections,
    mixTags,
  ]);
  return (
    <div className="dpLine">
      <span className="dpTitle">{title}</span>
      <button
        disabled={before == null}
        aria-label={name + " previous phrase"}
        onClick={() => before != null && select(before)}
      >
        <Icon name="arrow" reverse size={12} />
      </button>
      <select
        aria-label={name + " phrase"}
        value={at}
        onChange={(e) => select(Number(e.target.value))}
      >
        {!rows.some((r) => r.at === at) && (
          <option value={at}>{clock(at)}</option>
        )}
        {sections.map((r, index) => (
          <option key={index} value={r.at}>
            {sectionHint(r)} {clock(r.at)}
          </option>
        ))}
      </select>
      <button
        disabled={after == null}
        aria-label={name + " next phrase"}
        onClick={() => after != null && select(after)}
      >
        <Icon name="arrow" size={12} />
      </button>
      <div className="dpWave">
        <canvas ref={node} aria-hidden="true" />
        <i
          className="dpHead"
          style={{
            ...markVars(devicePixelRatio),
            left: ((offset - view + 8) / 32) * 100 + "%",
          }}
        />
      </div>
      {([-1, 1] as const).map((n) => (
        <button
          key={n}
          aria-label={
            name + (n === -1 ? " back one beat" : " forward one beat")
          }
          disabled={at + n * step < 0 || at + n * step >= sound.frames}
          onClick={() => select(Math.round(at + n * step))}
        >
          {n === 1 ? "+1" : "−1"}
        </button>
      ))}
    </div>
  );
}
