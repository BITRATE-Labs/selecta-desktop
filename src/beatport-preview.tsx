import { useEffect, useState } from "react";
import { HZ, clock } from "./api";
import { callBP, type Proposal } from "./beatport";
import { Icon } from "./icons";

export function FilePreview({
  file,
  track,
}: {
  file: Proposal;
  track: string;
}) {
  const { ticket, separate } = file;
  const [frames, length] = useState(() =>
    Math.round((Number(file.duration) || 0) * HZ),
  );
  const [start, seek] = useState(0);
  const [position, move] = useState<number | null>(null);
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
  const playing = position !== null;
  useEffect(
    () => () => {
      void callBP("preview_close", { ticket }).catch(() => {});
    },
    [ticket],
  );
  useEffect(() => {
    if (!playing) return;
    let alive = true;
    let handle: number;
    async function tick() {
      try {
        const at = await callBP<number | null>("preview_position", { ticket });
        if (!alive) return;
        move(at);
        if (at !== null) handle = window.setTimeout(tick, 120);
      } catch {
        if (alive) move(null);
      }
    }
    handle = window.setTimeout(tick, 100);
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [playing, ticket]);
  async function toggle() {
    if (busy) return;
    fail("");
    working(true);
    try {
      if (playing) {
        await callBP("preview_stop", { ticket });
        move(null);
      } else {
        const actual = await callBP<number>("preview_play", {
          ticket,
          track,
          at: start,
          separate,
        });
        length(actual);
        move(start);
      }
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  return (
    <div className="bpListen" data-ticket={ticket}>
      <div>
        <button
          data-id="bp-preview-play"
          aria-pressed={playing}
          onClick={() => void toggle()}
          disabled={busy}
        >
          <Icon
            name={playing ? "stop" : separate ? "phones" : "play"}
            size={14}
          />
          {playing
            ? "Stop preview"
            : busy
              ? "Preparing…"
              : separate
                ? "Preview in headphones"
                : "Preview on speakers"}
        </button>
        <time data-id="bp-preview-position">{clock(position ?? start)}</time>
      </div>
      {frames > HZ && (
        <input
          type="range"
          data-id="bp-preview-range"
          aria-label="Preview start"
          aria-valuetext={clock(position ?? start)}
          value={position ?? start}
          min={0}
          max={Math.max(1, frames - 1)}
          step={HZ / 4}
          disabled={busy || playing}
          onChange={(e) =>
            seek(
              Math.min(
                Math.max(0, frames - HZ / 4),
                Number(e.currentTarget.value),
              ),
            )
          }
        />
      )}
      {error && (
        <small className="bpWarn" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
