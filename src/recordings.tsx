import { localStorage } from "./window-storage.ts";
import { newPractice } from "./end-request";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  performanceMode,
  watchPendingStream,
  startPerformanceStream,
} from "./performance-stream";
import { importLabels, queueLabel, type SessionTake } from "./session-label";
import {
  clock,
  complain,
  send,
  listening,
  wavOnly,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { getSetting, setSetting, useSetting } from "./settings-store";

export function readRecordedSet(key: string, recover = true) {
  return send<SessionTake | null>("recordings", {
    action: "passages",
    key,
    recover,
  });
}

export function useSessionLabels(
  s: Snapshot | undefined,
  performance: boolean,
) {
  const ready = !!s?.recordings && "__TAURI_INTERNALS__" in window;
  const active = s?.recordings?.active ?? undefined;
  performance = performance && !newPractice(active);
  const seen = useRef(new Set<string>());
  const previous = useRef<{ name: string; performance: boolean }>(undefined);
  const frame = s?.record?.[0];
  useEffect(() => {
    if (!ready || !active) return;
    const continuing = previous.current?.name === active;
    if (
      continuing &&
      (previous.current?.performance === performance || frame === undefined)
    )
      return;
    previous.current = { name: active, performance };
    seen.current.add(active);
    try {
      queueLabel(
        localStorage,
        active,
        performance ? "Performance" : "Practice",
        continuing ? frame : 0,
      );
    } catch {
      complain(
        "Couldn’t save the session label. You can set it in Recordings.",
      );
    }
  }, [ready, active, performance, frame]);
  useEffect(() => {
    if (!ready) return;
    // Let the writer finish. On relaunch we can also recover the most recent
    // committed checkpoint from a session interrupted by a crash.
    let cancelled = false;
    async function processClosed(retry: boolean) {
      let writing = false;
      try {
        await importLabels(localStorage, active, async (key) => {
          if (cancelled) return null;
          try {
            const recent = seen.current.has(key);
            const take = await readRecordedSet(key, !recent);
            if (!take && recent) writing = true;
            return take;
          } catch {
            if (!cancelled)
              complain("Couldn’t read a saved set. Check it in Recordings.");
            return null;
          }
        });
      } catch {
        complain("Couldn’t save set history. Check Recordings.");
      }
      if (retry && writing && !cancelled)
        timer = window.setTimeout(() => void processClosed(false), 5000);
    }
    let timer = window.setTimeout(() => void processClosed(true), 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [ready, active]);
}

export function LiveFlag({ disabled }: { disabled: boolean }) {
  const [marked, set] = useState<number>();
  const [saving, busy] = useState(false);
  useEffect(() => {
    if (marked === undefined) return;
    const timeout = setTimeout(() => set(undefined), 1600);
    return () => clearTimeout(timeout);
  }, [marked]);
  async function mark() {
    if (saving || disabled) return;
    busy(true);
    try {
      set(await send<number>("record_flag"));
    } catch (e) {
      complain(e);
    } finally {
      busy(false);
    }
  }
  return (
    <button
      className="liveFlag"
      data-id="record-flag"
      data-at={marked}
      aria-label="Flag this moment"
      data-hint="Flag this moment for review"
      disabled={disabled || saving}
      onClick={() => void mark()}
    >
      <Icon name="checkpoint" size={17} fill />
      <span role="status">{marked === undefined ? "Flag" : clock(marked)}</span>
    </button>
  );
}
export function RecordStopped({ text }: { text: string }) {
  return (
    <div className="recordStopped" role="alert" data-id="record-stopped">
      <p>{text}</p>
      <button
        data-id="record-stopped-close"
        onClick={() =>
          void send("recordings", { action: "dismiss" }).catch(complain)
        }
      >
        OK
      </button>
    </div>
  );
}
type Format = "both" | "audio" | "replay";
export function useRecordingFormat() {
  const automatic = useSetting("record.auto");
  return {
    format: useSetting("record.format") as Format,
    automatic: "__TAURI_INTERNALS__" in window && automatic,
    setAutomatic: (value: boolean) => setSetting("record.auto", value),
    performance: useSetting("record.performance"),
    setPerformance: (value: boolean, gesture?: Event) => {
      const previous = getSetting("record.performance");
      setSetting("record.performance", value);
      void startPerformanceStream(gesture, previous, value).catch(complain);
    },
    change: (value: Format) => setSetting("record.format", value),
  };
}
export function useAutoRecording(
  s: Snapshot | undefined,
  enabled: boolean,
  format: Format,
  suspended: boolean,
) {
  const info = s?.recordings;
  const inputs = !!s && wavOnly(s);
  const replay = !inputs && format !== "audio";
  const wav = inputs || format !== "replay";
  const armed = info?.armed;
  const disarm = !!info && !enabled && (!!armed || info.automatic);
  const arm =
    enabled &&
    !suspended &&
    !!info &&
    !info.stopped &&
    !!s?.room?.online &&
    !s.review &&
    !s.record &&
    !listening(s) &&
    (s.audio.running || s.audio.continuing) &&
    (armed?.[0] !== replay || armed?.[1] !== wav);
  useEffect(() => {
    if (disarm) void send("disarm_recording").catch(complain);
    else if (arm) void send("arm_recording", { replay, wav }).catch(complain);
  }, [arm, disarm, replay, wav, info?.folder, s?.room?.invite]);
}
export function RecordingMode({
  performance,
  setPerformance,
  prefix = "record",
}: Pick<
  ReturnType<typeof useRecordingFormat>,
  "performance" | "setPerformance"
> & { prefix?: string }) {
  const mode = useSyncExternalStore(watchPendingStream, performanceMode);
  const goLive =
    performance || mode === "off"
      ? ""
      : mode === "always"
        ? "Performance · Go live automatically"
        : "Performance · Ask before going live";
  return (
    <div
      className="recordModes"
      role="group"
      aria-label="Recording mode"
      data-performance={performance}
    >
      {["Practice", "Performance"].map((name, i) => (
        <button
          type="button"
          key={name}
          data-id={prefix + "-" + name.toLowerCase()}
          aria-label={i === 1 && goLive ? goLive : name}
          aria-pressed={performance === (i === 1)}
          data-stream-ready={
            i === 1 && mode === "always" && !performance ? true : undefined
          }
          data-hint={
            i === 1 ? goLive || "Record a set" : "Record a practice session"
          }
          onClick={(e) => setPerformance(i === 1, e.nativeEvent)}
        >
          <span>{name}</span>
          <small aria-hidden="true">{i === 1 ? "Perf" : "Prac"}</small>
        </button>
      ))}
    </div>
  );
}

export function RecordingSettings({
  format,
  change,
  performance,
  setPerformance,
  close,
  external,
  open,
}: ReturnType<typeof useRecordingFormat> & {
  close: () => void;
  // A recording is open now, so changes wait for the next one.
  open: boolean;
  external: boolean;
}) {
  const replay = format !== "audio",
    wav = format !== "replay";
  return (
    <Pop title="Recording settings" close={close}>
      <div className="capture">
        <RecordingMode
          performance={performance}
          setPerformance={setPerformance}
        />
        {open && <p>From the next recording</p>}
        <label className="check">
          <input
            data-id="wav"
            type="checkbox"
            checked={wav}
            disabled={!replay}
            onChange={(e) => change(e.target.checked ? "both" : "replay")}
          />
          Stereo mix · WAV
        </label>
        <label className="check">
          <input
            data-id="replay"
            type="checkbox"
            checked={replay}
            disabled={!wav}
            onChange={(e) => change(e.target.checked ? "both" : "audio")}
          />
          Replay
        </label>
        {!wav && <p>Replay needs the original tracks.</p>}
        {external && <p className="amber">Line and mic are only in the WAV.</p>}
        <div className="line">
          <button className="primary" data-id="recording-done" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Pop>
  );
}
