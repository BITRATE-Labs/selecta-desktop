import { memo } from "react";
import { cssSide, letter, type Moment, type Review, type Side } from "./api";
import { Icon } from "./icons";
import { recordingClock as clock } from "./mix-labels";
import type { useReplayScrub } from "./replay-scrub";

type ChartProps = Pick<
  ReturnType<typeof useReplayScrub>,
  "chart" | "line" | "slider"
> & {
  meta: Review;
  lanes: Side[];
  name: (id: string) => string;
  points: Moment[];
  visible: { start: number; end: number };
  goto: (at: number) => void;
};

// The scrubber moves the needle and thumb via stable refs. A new cursor alone
// should never rebuild every passage label and saved point in a long set.
export const ReviewChart = memo(function ReviewChart({
  meta,
  lanes,
  name,
  points,
  visible,
  goto,
  chart,
  line,
  slider,
}: ChartProps) {
  const total = meta.info.frames;
  const pct = (x: number) => (100 * x) / total + "%";
  return (
    <div className="scrub">
      <div className="laneLabels">
        {lanes.map((i) => (
          <b className={cssSide(i)} key={i}>
            {letter(i)}
          </b>
        ))}
      </div>
      <div className="lanes" style={{ height: lanes.length * 10 }} ref={chart}>
        {meta.passages.map((p, i) => (
          <span
            key={i}
            data-hint={
              letter(p.side) +
              " · " +
              name(p.id) +
              " · " +
              clock(p.start, true) +
              " to " +
              clock(p.end, true)
            }
            className={cssSide(p.side)}
            style={{
              left: pct(p.start),
              width: pct(p.end - p.start),
              top: 1 + p.side * 10,
            }}
          />
        ))}
        {visible.start > 0 && (
          <div
            className="outsideSet"
            style={{
              left: 0,
              width: pct(visible.start),
              borderRightWidth: 2,
            }}
          />
        )}
        {visible.end < total && (
          <div
            className="outsideSet"
            style={{
              right: 0,
              width: pct(total - visible.end),
              borderLeftWidth: 2,
            }}
          />
        )}
        {points.map((m) => (
          <button
            key={m.at}
            className={
              "savedPoint" +
              (m.flagged ? " hasFlag" : m.favorite ? "" : " hasNote")
            }
            data-id={m.flagged ? "flag-" + m.at : undefined}
            aria-label={
              "Jump to " +
              (m.flagged ? "flag" : m.favorite ? "favorite" : "note") +
              " at " +
              clock(m.at, true)
            }
            data-hint={
              clock(m.at, true) +
              (m.note ? " · " + m.note : m.flagged ? " · Flag" : " · Favorite")
            }
            style={{ left: pct(m.at) }}
            onClick={(e) => {
              e.stopPropagation();
              goto(m.at);
            }}
          >
            <Icon
              name={m.flagged ? "checkpoint" : m.favorite ? "star" : "note"}
              size={13}
              fill={m.favorite || m.flagged}
            />
          </button>
        ))}
        <div className="replayLineClip">
          <i ref={line} data-id="replay-needle" />
        </div>
      </div>
      <input
        type="range"
        aria-label="Replay time"
        data-id="replay-slider"
        ref={slider}
        defaultValue={0}
        min={0}
        max={total - 1}
      />
    </div>
  );
});
