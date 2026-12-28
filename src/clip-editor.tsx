import { useEffect, useRef, useState } from "react";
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
import { clipOutput, type ClipOutput } from "./clip-output";

type Recording = Sound & { focus: number; started?: number | null };
type Output = { path: string; frames: number; attenuation: number };
type Props = { name?: string; at?: number; s: Snapshot; close: () => void };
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
  // Where the clip is heard. Undefined while it does not play.
  const [head, seek] = useState<number>();
  const [started, watch] = useState(0);
  const turn = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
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
  const id = source?.id;
  const playing = head !== undefined;
  const output = clipOutput(s.audio);
  // In the order of the presses, so that the last one counts.
  function play(at?: number) {
    if (busy || (at === undefined ? !playing : !output.route)) return;
    const now = ++turn.current;
    seek(at);
    watch(0);
    if (at !== undefined) warn("");
    queue.current = queue.current
      .then(() =>
        at === undefined
          ? send("clip_stop", { id })
          : send("clip_preview", { id, cut, at, ...output.route }),
      )
      .then(() => {
        if (at !== undefined && now === turn.current) watch(now);
      })
      .catch((e) => {
        if (now !== turn.current) return;
        seek(undefined);
        warn(String(e));
      });
    return queue.current;
  }
  const toggle = () => {
    if (range) void play(playing ? undefined : range.start);
  };
  useEffect(() => {
    if (!started) return;
    let active = true;
    let timer = 0;
    const read = () =>
      void send<number | null>("clip_at", { id })
        .catch(() => null)
        .then((at) => {
          if (!active) return;
          seek(at ?? undefined);
          if (at == null) watch(0);
          else timer = window.setTimeout(read, 32);
        });
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [started, id]);
  function changed() {
    void play();
    save(undefined);
    mark(false);
    warn("");
  }
  async function run(op: "save" | "copy") {
    if (busy || !cut) return;
    work(op);
    warn("");
    try {
      await play();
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
  return (
    <Pop
      title="Clip recording"
      close={close}
      dismissal={busy ? "locked" : "explicit"}
      space={toggle}
    >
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
            <ClipHeading
              source={source}
              recording={!name}
              busy={!!busy}
              latest={() => {
                changed();
                move(undefined);
                open(undefined);
                reload(refresh + 1);
              }}
            />
            <RecordingFlags
              source={source}
              busy={!!busy}
              center={(frame) => {
                const start = Math.max(
                  0,
                  Math.min(source.frames - n, frame - Math.floor(n / 2)),
                );
                if (start !== range.start) changed();
                move({ ...range, start, end: start + n, center: frame });
              }}
            />
            <fieldset disabled={!!busy} className="clipTools">
              <SampleGrid
                track={source}
                range={range}
                fades={cut}
                position={head}
                playFrom={(frame) => void play(frame)}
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
            <ClipActions
              busy={busy}
              playing={playing}
              output={output}
              separate={s.audio.separate}
              toggle={toggle}
              run={run}
              saved={saved}
              copied={copied}
            />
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

function ClipHeading({
  source,
  recording,
  busy,
  latest,
}: {
  source: Recording;
  recording: boolean;
  busy: boolean;
  latest: () => void;
}) {
  const when = timeLabel(source.title, source.started);
  return (
    <div className="clipHeading">
      <strong>{when}</strong>
      <span>
        {source.beatgrid
          ? Number(source.marks.bpm.toFixed(2)) + " BPM near selection"
          : "Time grid"}
      </span>
      {recording && (
        <>
          <span className="clipLive">Recording continues</span>
          <button className="bare" disabled={busy} onClick={latest}>
            Use latest audio
          </button>
        </>
      )}
    </div>
  );
}

function RecordingFlags({
  source,
  busy,
  center,
}: {
  source: Recording;
  busy: boolean;
  center: (frame: number) => void;
}) {
  if (!source.flags?.length) return null;
  return (
    <div className="clipFlags" role="group" aria-label="Recording flags">
      {source.flags.map((frame) => (
        <button
          key={frame}
          type="button"
          className="bare"
          disabled={busy}
          data-id={"clip-flag-" + frame}
          aria-label={"Center clip on flag at " + clock(frame, true)}
          data-hint={"Center clip on " + clock(frame, true)}
          onClick={() => center(frame)}
        >
          <Icon name="checkpoint" size={13} fill />
          {clock(frame, true)}
        </button>
      ))}
    </div>
  );
}

type ActionProps = {
  busy: string;
  playing: boolean;
  output: ClipOutput;
  separate: boolean;
  toggle: () => void;
  run: (op: "save" | "copy") => Promise<void>;
  saved?: Output;
  copied: boolean;
};

function ClipActions({
  busy,
  playing,
  output,
  separate,
  toggle,
  run,
  saved,
  copied,
}: ActionProps) {
  return (
    <>
      <div className="clipActions">
        <button
          data-id="clip-play"
          disabled={!!busy || (!playing && !output.route)}
          aria-pressed={playing}
          aria-description={output.label}
          aria-keyshortcuts="Space"
          data-hint={(playing ? "Stop" : "Play") + " · Space"}
          onClick={toggle}
        >
          <Icon
            name={playing ? "stop" : separate ? "phones" : "play"}
            size={14}
          />
          {playing ? "Stop" : "Play"}
        </button>
        <span role="status" data-id="clip-output">
          {output.label}
        </span>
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
          {copyLabel(busy, copied, saved)}
        </button>
      </div>
      {saved && <SavedClip saved={saved} copied={copied} />}
    </>
  );
}

function copyLabel(busy: string, copied: boolean, saved?: Output) {
  if (busy === "copy") return "Copying…";
  if (copied) return "Copy again";
  return saved ? "Copy file" : "Save & copy";
}

function SavedClip({ saved, copied }: { saved: Output; copied: boolean }) {
  return (
    <div
      role="status"
      className="clipSaved"
      data-id="clip-saved"
      data-copied={copied}
    >
      <strong>{copied ? "Copied" : "Clip saved"}</strong>
      {saved.attenuation > 0.001 && (
        <span> Copy lowered {saved.attenuation.toFixed(1)} dB</span>
      )}
      <div>{saved.path}</div>
    </div>
  );
}
