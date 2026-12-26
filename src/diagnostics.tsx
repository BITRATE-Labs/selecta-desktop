import { useEffect, useRef, useState } from "react";
import {
  send,
  complain,
  type BuildInfo,
  type Health,
  type Snapshot,
} from "./api";
import { LiveStrip, type TitleOf } from "./live-strip";
import { Pop } from "./widgets";
import { buildKind } from "./flags";
import { Icon } from "./icons";
import { Performance } from "./health";
import { ControlMap, type Counts, type CountAction } from "./control-map";
import "./diagnostics.css";
type Packet = {
  input: number;
  us: number;
  status: number;
  number: number;
  value: number | null;
};
export type Report = {
  build: BuildInfo;
  test_profile: boolean;
  audio: {
    driver: string;
    simulated: boolean;
    running: boolean;
    error: boolean;
    output_hz: number | null;
    last_block_frames: number;
    overloads: number;
    callbacks: number;
    cue_isolated: boolean;
    longest_interval_us: number;
  };
  midi: {
    inputs: number;
    learned: number;
    model: string | null;
    listening: boolean;
    messages: number;
    delayed_resets: number;
    events: Packet[];
  };
  session: {
    kind: "solo" | "room" | "review";
    playing?: number;
    connected?: boolean;
    rtt_ms?: number;
    clock?: { held_while_playing_frames: number };
    writer_failed?: boolean;
  };
  health: Health;
  usage_enabled: boolean;
  controls: Counts;
};
export type ReportPreview = { text: string; id: string };
const ask = (action: string) => send<Report>("diagnostics", { action });
const typeOf = (row: Packet) => {
  const n = row.status >> 4;
  if (n === 9 && !row.value) return "Note off";
  return (
    ["Note off", "Note on", "Pressure", "CC", "Program", "Pressure", "Pitch"][
      n - 8
    ] ?? "Message"
  );
};
function description(row: Packet) {
  const kind = typeOf(row);
  if (row.status >> 4 === 14)
    return kind + " " + ((row.value ?? 0) * 128 + row.number - 8192);
  return kind + " " + row.number + (row.value == null ? "" : " · " + row.value);
}
function Activity({ report: s }: { report: Report }) {
  const a = s.audio;
  const live = s.session;
  const problems = [
    a.error || !a.running ? "Check the selected output in Audio." : null,
    live.writer_failed
      ? "The last recording write failed. Check disk space."
      : null,
    live.clock?.held_while_playing_frames
      ? "The room waited for audio during playback. Check connection details."
      : null,
    s.midi.delayed_resets
      ? "Some controls arrived late and were released. Press again."
      : null,
  ].filter(Boolean);
  return (
    <>
      <div className="diagSignals">
        <section>
          <div>
            <Icon name="waves" />
            <strong>
              {a.driver} {a.running ? "running" : "stopped"}
            </strong>
          </div>
          <span>
            {a.output_hz ? a.output_hz / 1000 + " kHz" : "Output unavailable"}
            {a.last_block_frames ? " · " + a.last_block_frames + " frames" : ""}
          </span>
          <small>
            {a.cue_isolated
              ? "Separate cue active"
              : "Separate cue unavailable"}
          </small>
        </section>
        <section>
          <div>
            <Icon name="room" />
            <strong>
              {live.kind === "room"
                ? live.connected
                  ? "In room"
                  : "Reconnecting"
                : live.kind === "review"
                  ? "Review"
                  : "Offline practice"}
            </strong>
          </div>
          <span>
            {live.kind === "room"
              ? live.rtt_ms + " ms round trip"
              : live.kind === "review"
                ? "Read-only playback"
                : !live.playing
                  ? "Decks paused"
                  : live.playing + " playing"}
          </span>
          <small>
            Selecta {s.build.app} {buildKind()} · Room {s.build.network.major}.
            {s.build.network.minor}
          </small>
        </section>
      </div>
      {problems.length > 0 && (
        <div className="diagProblems">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
      )}
    </>
  );
}
export function Diagnostics({
  s,
  title,
  close,
}: {
  s: Snapshot;
  title: TitleOf;
  close: () => void;
}) {
  const [state, show] = useState<Report>();
  const [preview, review] = useState<ReportPreview>();
  const [error, warn] = useState("");
  const [saved, save] = useState("");
  const [busy, working] = useState(false);
  const request = useRef(0);
  const alive = useRef(true);
  const touched = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (touched.current) void ask("clear").catch(complain);
    };
  }, []);
  useEffect(() => {
    if (preview || busy) return;
    let active = true;
    let timer = 0;
    async function refresh() {
      const rev = request.current;
      try {
        const next = await ask("status");
        if (active && rev === request.current) show(next);
      } catch (e) {
        if (active) warn(String(e));
      }
      if (active) timer = window.setTimeout(refresh, 240);
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [busy, preview]);
  async function act(
    action: CountAction | "listen" | "stop" | "clear" | "preview" | "save",
  ) {
    warn("");
    save("");
    working(true);
    request.current++;
    touched.current = true;
    try {
      if (action === "save")
        save(await send<string>("diagnostics", { action, id: preview?.id }));
      else if (action === "preview") {
        if (state?.midi.listening) show(await ask("stop"));
        review(await send<ReportPreview>("diagnostics", { action }));
      } else show(await ask(action));
    } catch (e) {
      warn(String(e));
    } finally {
      if (!alive.current) void ask("clear").catch(complain);
      else working(false);
    }
  }
  const m = state?.midi;
  const count = m?.messages ?? 0;
  return (
    <Pop title={preview ? "Review diagnostics" : "Diagnostics"} close={close}>
      {state?.midi.listening && (
        <LiveStrip s={s} title={title}>
          Your controller can’t move the mix while Selecta listens.
        </LiveStrip>
      )}
      <section className="diagPanel">
        {preview ? (
          <>
            <p>
              Only the text below goes into the local file. It includes the last
              128 controller messages from your check, if any, and recent logs.
            </p>
            <textarea
              readOnly
              aria-label="Report contents"
              data-id="diagnostic-json"
              value={preview.text}
            />
            {saved ? (
              <div className="diagSaved" data-id="diagnostic-saved">
                <strong>Saved on this computer</strong>
                <span>{saved}</span>
              </div>
            ) : (
              <p>
                {state?.usage_enabled
                  ? "Usage sharing counts the save. The report stays on this computer."
                  : "Nothing is sent."}
              </p>
            )}
            <div className="diagButtons">
              <button
                onClick={() => {
                  warn("");
                  review(undefined);
                  save("");
                }}
                disabled={busy}
                data-id="diagnostic-back"
              >
                Back
              </button>
              {saved ? (
                <button
                  className="primary"
                  onClick={close}
                  data-id="diagnostic-done"
                >
                  Done
                </button>
              ) : (
                <button
                  className="primary"
                  onClick={() => void act("save")}
                  disabled={busy}
                  data-id="diagnostic-save"
                >
                  Save report
                </button>
              )}
            </div>
          </>
        ) : state && m ? (
          <>
            <Activity report={state} />
            <Performance health={state.health} />
            <ControlMap counts={state.controls} act={act} busy={busy} />
            <section className="diagInput">
              <div className="diagTitle">
                <div>
                  <strong>Controller input</strong>
                  <small>
                    {m.inputs} MIDI {m.inputs === 1 ? "input" : "inputs"} ·{" "}
                    {m.learned} learned{m.model ? " · DDJ-" + m.model : ""}
                  </small>
                </div>
                {m.listening ? (
                  <button
                    className="diagStop"
                    disabled={busy}
                    onClick={() => void act("stop")}
                    data-id="diagnostic-stop"
                  >
                    Stop listening
                  </button>
                ) : (
                  <button
                    disabled={busy || !m.inputs}
                    data-id="diagnostic-listen"
                    onClick={() => void act("listen")}
                  >
                    {count ? "New check" : "Listen"}
                  </button>
                )}
              </div>
              <p>
                {m.listening
                  ? "Move one control at a time. MIDI stays out of the mix until you stop."
                  : !m.inputs
                    ? "Open MIDI Learn and choose Connect / rescan MIDI."
                    : count
                      ? "Listening stopped. Controller input goes to the decks again."
                      : "Test a pad or fader without moving the decks. Any connected MIDI input works."}
              </p>
              {m.listening || count ? (
                <div className="diagEvents" data-id="diagnostic-events">
                  {!count ? (
                    <small>Waiting for input…</small>
                  ) : (
                    m.events
                      .slice(-4)
                      .reverse()
                      .map((row, i) => (
                        <div key={count - i}>
                          <span>Input {row.input}</span>
                          <span>Ch {(row.status & 15) + 1}</span>
                          <strong>{description(row)}</strong>
                          <code>
                            {[row.status, row.number, row.value]
                              .filter((n): n is number => n !== null)
                              .map((n) =>
                                n.toString(16).padStart(2, "0").toUpperCase(),
                              )
                              .join(" ")}
                          </code>
                        </div>
                      ))
                  )}
                </div>
              ) : null}
              {!!count && (
                <small data-id="diagnostic-count">
                  {count} messages · {m.events.length} in report
                </small>
              )}
            </section>
            <p>
              Review audio timing, room health, controller messages, recent logs
              and crash reports before saving. Track names, file paths, room
              codes and invites stay out. Logs may name your audio driver or
              controller.
            </p>
            <div className="diagButtons">
              {!!count && (
                <button
                  disabled={busy}
                  onClick={() => void act("clear")}
                  data-id="diagnostic-clear"
                >
                  Clear check
                </button>
              )}
              <button
                className="primary"
                disabled={busy}
                data-id="diagnostic-review"
                onClick={() => void act("preview")}
              >
                {m.listening ? "Stop and review" : "Review report"}
              </button>
            </div>
          </>
        ) : null}
        {error && (
          <p className="diagError" role="alert">
            {error}
          </p>
        )}
      </section>
    </Pop>
  );
}
