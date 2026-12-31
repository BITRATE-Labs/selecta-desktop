import type { Ref } from "react";
import { createPortal } from "react-dom";
import {
  act,
  blank,
  clock,
  letter,
  type Deck,
  type Loading,
  type Role,
  type Side,
} from "./api";
import { Icon } from "./icons";
import { overviewBuffer } from "./overview-buffer";
import { MixMarkTip } from "./mix-mark-tip";
import type { MixMark } from "./wave-markers";

export function WaveHint({
  tip,
  heading,
  body,
  mark,
}: {
  tip: Ref<HTMLDivElement>;
  heading: string;
  body: string;
  mark?: MixMark;
}) {
  if (mark)
    return createPortal(<MixMarkTip tip={tip} mark={mark} />, document.body);
  return createPortal(
    <div
      ref={tip}
      className="deckHint"
      role="tooltip"
      data-agent-secret
      style={{
        whiteSpace: body.split("\n", 16).length < 16 ? "pre-wrap" : "normal",
        maxWidth: "min(54em, calc(100vw - 24px))",
      }}
    >
      <strong>{heading}</strong>
      {body}
    </div>,
    document.body,
  );
}

export function OverviewRegions({
  d,
  i,
  transfer,
  role,
  readonly,
  preparing,
}: {
  d: Deck;
  i: Side;
  transfer?: Loading | null;
  role?: Role;
  readonly: boolean;
  preparing: boolean;
}) {
  const buffer = overviewBuffer(d, transfer, role);
  return (
    <>
      {!readonly && preparing && (
        <span className="seeking">Choose a starting beat</span>
      )}
      {d.loop_out > d.loop_in && d.loop_out > 0 && d.loop_in < d.length && (
        <span
          className="loopRegion"
          style={{
            left: (Math.max(d.loop_in, 0) / d.length) * 100 + "%",
            right: (1 - Math.min(1, d.loop_out / d.length)) * 100 + "%",
          }}
        />
      )}
      {buffer && (
        <RoomCoverage
          d={d}
          i={i}
          buffer={buffer}
          readonly={readonly}
          preparing={preparing}
        />
      )}
    </>
  );
}

function RoomCoverage({
  d,
  i,
  buffer,
  readonly,
  preparing,
}: {
  d: Deck;
  i: Side;
  buffer: NonNullable<ReturnType<typeof overviewBuffer>>;
  readonly: boolean;
  preparing: boolean;
}) {
  const { ghost, retry } = buffer;
  const left = (t: number) => (t / d.length) * 100 + "%";
  return (
    <>
      <span
        className="roomCoverage"
        role="img"
        aria-label={
          buffer.ranges
            .map(
              ([a, b]) =>
                "Room audio ready from " + clock(a) + " to " + clock(b),
            )
            .join(", ") || "Room audio loading"
        }
      >
        {buffer.ranges.map(([a, b]) => (
          <span
            className="roomRange"
            key={a}
            style={{
              left: left(a),
              width: ((b - a) / d.length) * 100 + "%",
            }}
          />
        ))}
      </span>
      {ghost && (!readonly || ghost.automatic) && (
        <span
          className="seekGhost"
          style={{ left: left(ghost.at) }}
          role="img"
          aria-label={
            (ghost.automatic
              ? "Preparing jump to "
              : "Jump waiting for confirmation at ") + clock(ghost.at)
          }
        />
      )}
      {retry != null && !readonly && !preparing && (
        <button
          type="button"
          className="seekRetry"
          data-ready={ghost?.ready}
          aria-label={
            (ghost?.ready ? "Jump to " : "Retry jump to ") + clock(retry)
          }
          style={{
            left: "clamp(0px, calc(" + left(retry) + " - 11px), 100% - 22px)",
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void act(i, d, "seek", retry);
          }}
        >
          <Icon name="jump" size={14} />
        </button>
      )}
    </>
  );
}

export function EmptyWave({
  id,
  i,
  stacked,
  readonly,
  load,
  error,
}: {
  id: string;
  i: Side;
  stacked: boolean;
  readonly: boolean;
  load?: () => void;
  error?: string;
}) {
  return (
    <div className="emptyWave">
      {stacked && <b className="waveId">{letter(i)}</b>}
      {id === blank ? (
        load && !readonly ? (
          <button
            className="loadTarget"
            aria-label={"Load on deck " + letter(i)}
            onClick={load}
          >
            <Icon name="song" size={18} />
            Load selection <kbd>{i + 1}</kbd>
          </button>
        ) : (
          <span>Empty</span>
        )
      ) : (
        <span className={error ? "bad" : "preparing"}>
          {error || "Preparing audio…"}
        </span>
      )}
    </div>
  );
}
