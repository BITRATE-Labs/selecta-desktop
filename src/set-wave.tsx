import { useEffect, useState } from "react";
import { HZ, clock, send, type Review } from "./api";
import { SampleGrid, type Range, type Sound } from "./sample-grid";
import "./sampler.css";
import "./clip-editor.css";
import "./set-wave.css";
import { followClip, type ClipOutput, type ClipRoute } from "./clip-output";

type Span = { start: number; end: number };
type Props = Span & {
  meta: Review;
  onChange: (start: number, end: number) => void;
  output: ClipOutput;
  preview?: Span & ClipRoute & { tail?: boolean };
  audition: (tail: boolean) => void;
};
const flat = { fade_in: 0, fade_out: 0, curve: "linear" };
const close = (id: string) =>
  send("clip_close", { id, set: true }).catch(() => {});

export function SetWave(props: Props) {
  return <RecordingWave key={props.meta.name} {...props} />;
}

function RecordingWave({
  meta,
  start,
  end,
  preview,
  output,
  audition,
  onChange,
}: Props) {
  const [track, opened] = useState<Sound>();
  const [error, warn] = useState("");
  const [attempt, retry] = useState(0);
  const [busy, saving] = useState(false);
  const [message, report] = useState("");
  const total = meta.info.frames;
  const [view, move] = useState<Omit<Range, "start" | "end">>({
    center: total / 2,
    width: total,
    edge: "start",
    free: true,
    zoom: 0,
  });
  useEffect(() => {
    let active = true;
    let ticket: string | undefined;
    const timer = window.setTimeout(() => {
      void send<Sound>("clip_open", { key: meta.name, set: true })
        .then((source) => {
          if (!active || source.frames !== total) {
            void close(source.id);
            if (active)
              warn("Recording length changed. Reopen this recording.");
            return;
          }
          ticket = source.id;
          // A single deck's tempo cannot describe a whole set.
          opened({
            ...source,
            set: true,
            beatgrid: false,
            marks: { ...source.marks, grid: 0 },
          });
        })
        .catch((e) => {
          if (active) warn(String(e));
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (ticket) void close(ticket);
    };
  }, [meta.name, total, attempt]);

  useEffect(() => {
    if (!track || !preview) return;
    let active = true;
    let stopWatching: (() => void) | undefined;
    warn("");
    let { start, end } = preview;
    if (preview.tail) start = Math.max(start, end - 12 * HZ);
    else end = Math.min(end, start + 12 * HZ);
    void send("clip_preview", {
      id: track.id,
      separate: preview.separate,
      output_id: preview.output_id,
      set: true,
      at: start,
      cut: { ...flat, start, end },
    })
      .then(() => {
        if (active) stopWatching = followClip(track.id, warn);
      })
      .catch((e) => {
        if (active) warn(String(e));
      });
    return () => {
      active = false;
      stopWatching?.();
    };
  }, [preview, track]);

  if (!track)
    return error ? (
      <div role="alert">
        {error}{" "}
        <button
          onClick={() => {
            warn("");
            retry(attempt + 1);
          }}
        >
          Retry
        </button>
      </div>
    ) : (
      <div role="status">
        {meta.info.wav ? "Reading waveform…" : "Rendering replay audio…"}
      </div>
    );

  const id = track.id;
  async function save() {
    saving(true);
    warn("");
    report("");
    try {
      const result = await send<{ path: string; attenuation: number }>(
        "clip_save",
        {
          id,
          set: true,
          cut: { ...flat, start, end },
        },
      );
      const gain =
        result.attenuation > 0
          ? " · Peak reduced by " + result.attenuation.toFixed(2) + " dB"
          : "";
      report(
        "Saved " +
          clock(start, true) +
          " to " +
          clock(end, true) +
          gain +
          " · " +
          result.path,
      );
    } catch (e) {
      warn(String(e));
    } finally {
      saving(false);
    }
  }
  const range = { ...view, start, end };
  return (
    <section className="setWave" aria-label="Recording trim">
      <SampleGrid
        track={track}
        range={range}
        fades={flat}
        update={(next) => {
          move(next);
          if (next.start !== start || next.end !== end)
            onChange(next.start, next.end);
        }}
      />
      <div className="setWaveActions">
        {(["start", "end"] as const).map((edge) => (
          <label key={edge}>
            {edge === "start" ? "In frame" : "Out frame"}
            <input
              type="number"
              data-id={"set-" + edge}
              min={edge === "start" ? 0 : start + 1}
              max={edge === "start" ? end - 1 : total}
              key={range[edge]}
              defaultValue={range[edge]}
              onKeyDown={(e) => {
                if (e.key === "Escape")
                  e.currentTarget.value = String(range[edge]);
                if (e.key === "Enter" || e.key === "Escape")
                  e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const value = e.currentTarget.valueAsNumber;
                if (
                  !Number.isInteger(value) ||
                  !e.currentTarget.validity.valid
                ) {
                  e.currentTarget.value = String(range[edge]);
                  warn(
                    "Choose whole frames inside the recording, with In before Out.",
                  );
                  return;
                }
                if (value === range[edge]) return;
                warn("");
                move({ ...view, edge, center: value, free: true });
                onChange(
                  edge === "start" ? value : start,
                  edge === "end" ? value : end,
                );
              }}
            />
          </label>
        ))}
        <button
          aria-description={output.label}
          disabled={!output.route}
          onClick={() => audition(false)}
        >
          Play start
        </button>
        <button
          aria-description={output.label}
          disabled={!output.route}
          onClick={() => audition(true)}
        >
          Play end
        </button>
        <button
          disabled={!preview}
          onClick={() =>
            void send("clip_stop", { id, set: true }).catch((e) =>
              warn(String(e)),
            )
          }
        >
          Stop
        </button>
        <button
          data-id="set-export"
          className="primary"
          disabled={busy || start >= end || start < 0 || end > total}
          onClick={() => void save()}
        >
          {busy ? "Exporting…" : "Export WAV"}
        </button>
      </div>
      <span role="status" data-id="clip-output">
        {output.label}
      </span>
      <small> · 48 kHz · 16-bit WAV</small>
      {error && <div role="alert">{error}</div>}
      {message && <div role="status">{message}</div>}
    </section>
  );
}
