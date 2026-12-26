import { useEffect, useState } from "react";
import { HZ, clock, send, timeLabel, type Snapshot } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import {
  SampleGrid,
  initialRange,
  type Sound,
  type Range,
} from "./sample-grid";
import "./clip-editor.css";

type Recording = Sound & { focus: number; started?: number | null };
type Output = { path: string; frames: number; attenuation: number };
type Props = { name?: string; at?: number; s: Snapshot; close: () => void };
const stop = (id: string) => send("clip_stop", { id }).catch(() => {});
const done = (id: string) => send("clip_close", { id }).catch(() => {});
export function ClipEditor({ name, at, s, close }: Props) {
  const [source, open] = useState<Recording>();
  const [range, move] = useState<Range>();
  const [fades, fade] = useState({
    fade_in: 250,
    fade_out: 500,
    curve: "smooth",
  });
  const [busy, work] = useState("");
  const [error, warn] = useState("");
  const [saved, save] = useState<Output>();
  const [copied, mark] = useState(false);
  const [playing, listen] = useState("");
  const [refresh, reload] = useState(0);
  useEffect(() => {
    let active = true;
    let ticket: string | undefined;
    // Skip the abandoned first mount in development. A full recording scan
    // can take seconds, and only one source ticket can own the editor.
    const begin = window.setTimeout(() => {
      void send<Recording>("clip_open", { key: name, at })
        .then((t) => {
          ticket = t.id;
          if (!active) {
            void done(t.id);
            return;
          }
          const n = Math.min(30 * HZ, t.frames);
          const start = Math.min(
            t.frames - n,
            Math.max(0, t.focus - (at != null ? n / 2 : n)),
          );
          const end = start + n;
          const r = initialRange(t, undefined, { start, end });
          open(t);
          move({
            ...r,
            width: Math.min(t.frames, n * 1.35),
            zoom: Math.min(3, r.zoom + 1),
            free: !t.beatgrid,
          });
          fade((f) => ({
            ...f,
            fade_in: Math.min(f.fade_in, Math.floor((n / HZ) * 250)),
            fade_out: Math.min(f.fade_out, Math.floor((n / HZ) * 250)),
          }));
        })
        .catch((e) => {
          if (active) warn(String(e));
        });
    }, 0);
    return () => {
      window.clearTimeout(begin);
      active = false;
      if (ticket) void done(ticket);
    };
  }, [name, at, refresh]);
  const n = range ? range.end - range.start : 0;
  const maximum = Math.min(10000, Math.floor((n / HZ) * 500));
  const cut = range && {
    start: range.start,
    end: range.end,
    curve: fades.curve,
    fade_in: Math.round((Math.min(fades.fade_in, maximum) * HZ) / 1000),
    fade_out: Math.round((Math.min(fades.fade_out, maximum) * HZ) / 1000),
  };
  const previewAllowed =
    !!s.review ||
    s.audio.separate ||
    ((!s.room || s.room.role === "solo") &&
      !s.view.board.decks.some((d) => d.playing));
  function changed() {
    if (playing && source) {
      void stop(source.id);
      listen("");
    }
    save(undefined);
    mark(false);
    warn("");
  }
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(
      () => listen(""),
      Math.min(12000, (n / HZ) * 1000) + 60,
    );
    return () => clearTimeout(timer);
  }, [playing, n]);
  async function run(op: "save" | "copy" | "in" | "out") {
    if (busy || !source || !cut) return;
    const { id } = source;
    work(op);
    warn("");
    try {
      if (playing) {
        await stop(id);
        listen("");
        if (op === playing) return;
      }
      if (op === "in" || op === "out") {
        await send("clip_preview", {
          id,
          cut,
          tail: op === "out",
          review: !!s.review,
          separate: s.audio.separate,
        });
        listen(op);
        return;
      }
      if (!saved) {
        const file = await send<Output>("clip_save", { id, cut });
        save(file);
      }
      if (op === "copy") {
        await send("clip_copy", { id });
        mark(true);
      }
    } catch (e) {
      warn(String(e));
    } finally {
      work("");
    }
  }
  const when = source ? timeLabel(source.title, source.started) : "";
  return (
    <Pop title="Clip recording" close={busy ? () => {} : close}>
      <div
        className="sampleEditor recordingClip"
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.ctrlKey && !e.repeat) {
            e.preventDefault();
            void run("copy");
          }
        }}
      >
        {source && range && cut ? (
          <>
            <div className="clipHeading">
              <strong>{when}</strong>
              <span>
                {source.beatgrid
                  ? Number(source.marks.bpm.toFixed(2)) + " BPM near selection"
                  : "Time grid"}
              </span>
              {!name && (
                <>
                  <span className="clipLive">Recording continues</span>
                  <button
                    className="bare"
                    disabled={!!busy}
                    onClick={() => {
                      changed();
                      move(undefined);
                      open(undefined);
                      reload(refresh + 1);
                    }}
                  >
                    Use latest audio
                  </button>
                </>
              )}
            </div>
            {!!source.flags?.length && (
              <div
                className="clipFlags"
                role="group"
                aria-label="Recording flags"
              >
                {source.flags.map((frame) => (
                  <button
                    key={frame}
                    type="button"
                    className="bare"
                    disabled={!!busy}
                    data-id={"clip-flag-" + frame}
                    aria-label={"Center clip on flag at " + clock(frame, true)}
                    data-hint={"Center clip on " + clock(frame, true)}
                    onClick={() => {
                      const start = Math.max(
                        0,
                        Math.min(source.frames - n, frame - Math.floor(n / 2)),
                      );
                      if (start !== range.start) changed();
                      move({ ...range, start, end: start + n, center: frame });
                    }}
                  >
                    <Icon name="checkpoint" size={13} fill />
                    {clock(frame, true)}
                  </button>
                ))}
              </div>
            )}
            <fieldset disabled={!!busy} className="clipTools">
              <SampleGrid
                track={source}
                range={range}
                fades={cut}
                update={(r) => {
                  if (r.start !== range.start || r.end !== range.end) changed();
                  move(r);
                }}
              />
              <div className="clipEdges">
                <span>
                  In frame <b>{range.start.toLocaleString()}</b>
                </span>
                <span>
                  Out frame <b>{range.end.toLocaleString()}</b>
                </span>
                <span>
                  {n.toLocaleString()} frames · {((n * 4) / 1048576).toFixed(1)}{" "}
                  MB
                </span>
                <span>48 kHz stereo WAV</span>
              </div>
              <div className="clipFades">
                {(["fade_in", "fade_out"] as const).map((k) => {
                  const text = k === "fade_in" ? "Fade in" : "Fade out",
                    v = Math.min(fades[k], maximum);
                  return (
                    <label key={k}>
                      <span>{text}</span>
                      <input
                        aria-label={text + " length"}
                        type="range"
                        min="0"
                        max={maximum}
                        value={v}
                        data-id={"clip-" + k}
                        onDoubleClick={() => {
                          changed();
                          fade({ ...fades, [k]: 0 });
                        }}
                        onChange={(e) => {
                          changed();
                          fade({
                            ...fades,
                            [k]: e.currentTarget.valueAsNumber,
                          });
                        }}
                      />
                      <output>
                        {v
                          ? v >= 1000
                            ? +(v / 1000).toFixed(2) + " s"
                            : v + " ms"
                          : "Off"}
                      </output>
                    </label>
                  );
                })}
                <select
                  data-id="clip-curve"
                  value={fades.curve}
                  aria-label="Fade curve"
                  onChange={(e) => {
                    changed();
                    fade({ ...fades, curve: e.target.value });
                  }}
                >
                  <option value="linear">Linear</option>
                  <option value="smooth">Smooth</option>
                  <option value="equal_power">Equal power</option>
                </select>
              </div>
            </fieldset>
            <div className="clipActions">
              {previewAllowed ? (
                (["in", "out"] as const).map((edge) => (
                  <button
                    data-id={"preview-" + edge}
                    key={edge}
                    disabled={!!busy}
                    aria-pressed={playing === edge}
                    onClick={() => void run(edge)}
                  >
                    <Icon
                      name={
                        playing === edge
                          ? "stop"
                          : s.audio.separate && !s.review
                            ? "phones"
                            : "play"
                      }
                      size={14}
                    />
                    {playing === edge
                      ? "Stop"
                      : edge === "in"
                        ? "Listen to start"
                        : "Listen to end"}
                  </button>
                ))
              ) : (
                <small>Use separate headphones to preview during a mix.</small>
              )}
              <span className="grow" />
              <button
                disabled={!!busy || !!saved}
                onClick={() => void run("save")}
                data-id="clip-save"
              >
                {saved ? "Saved" : "Save WAV"}
              </button>
              <button
                disabled={!!busy}
                className="primary"
                onClick={() => void run("copy")}
                data-id="clip-copy"
                data-hint="Save a WAV and copy the file · Ctrl + Enter"
              >
                <Icon name="copy" size={15} />
                {busy === "copy"
                  ? "Copying…"
                  : copied
                    ? "Copy again"
                    : saved
                      ? "Copy file"
                      : "Save & copy"}
              </button>
            </div>
            {saved && (
              <div
                role="status"
                className="clipSaved"
                data-id="clip-saved"
                data-copied={copied}
              >
                <strong>
                  {copied
                    ? "File copied. Paste it into a chat."
                    : "Clip saved."}
                </strong>
                {saved.attenuation > 0.001 && (
                  <span>
                    {" "}
                    Share copy lowered {saved.attenuation.toFixed(1)} dB to fit
                    PCM.
                  </span>
                )}
                <div>{saved.path}</div>
              </div>
            )}
          </>
        ) : (
          !error && (
            <div className="clipPreparing" role="status" aria-live="polite">
              <div className="clipLoadingWave">
                <span>{refresh ? "Updating audio…" : "Preparing clip…"}</span>
                <div className="clipProgress" aria-hidden="true" />
              </div>
            </div>
          )
        )}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
      </div>
    </Pop>
  );
}
