import { useEffect, useRef, useState } from "react";
import { importLabels, queueLabel, type SessionTake } from "./session-label";
import {
  clock,
  complain,
  send,
  hasInputs,
  listening,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
const storage = "selecta-desktop.recording-format";
const liveMode = "selecta-desktop.performance";
const autoKey = "selecta-desktop.auto-record";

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
// Recording minutes left in `free` bytes. Bytes per second: 48 kHz stereo
// 32-bit float WAV, and replay files (80–96 kB/s measured, rounded up).
export function minutesLeft(
  free: number | null | undefined,
  replay: boolean,
  wav: boolean,
) {
  if (free == null || !(replay || wav)) return undefined;
  return Math.floor(free / ((wav ? 384_000 : 0) + (replay ? 100_000 : 0)) / 60);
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
function read(): Format {
  try {
    const value = localStorage.getItem(storage);
    if (value === "audio" || value === "replay") return value;
  } catch {
    /* The default is always available offline. */
  }
  return "both";
}
export function useRecordingFormat() {
  const [format, set] = useState(read);
  const [automatic, enable] = useState(() => {
    if (!("__TAURI_INTERNALS__" in window)) return false;
    try {
      return localStorage.getItem(autoKey) !== "0";
    } catch {
      return true;
    }
  });
  const [performance, switchMode] = useState(() => {
    try {
      return localStorage.getItem(liveMode) === "1";
    } catch {
      return false;
    }
  });
  return {
    format,
    automatic,
    setAutomatic(value: boolean) {
      enable(value);
      try {
        localStorage.setItem(autoKey, value ? "1" : "0");
      } catch {
        complain("The recording preference could not be saved.");
      }
    },
    performance,
    setPerformance(value: boolean) {
      switchMode(value);
      try {
        localStorage.setItem(liveMode, value ? "1" : "0");
      } catch {
        complain("The recording mode could not be saved.");
      }
    },
    change(value: Format) {
      set(value);
      try {
        localStorage.setItem(storage, value);
      } catch {
        complain("Recording preferences could not be saved.");
      }
    },
  };
}
export function useAutoRecording(
  s: Snapshot | undefined,
  enabled: boolean,
  format: Format,
  suspended: boolean,
) {
  const info = s?.recordings;
  const inputs = !!s && hasInputs(s.audio);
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
          aria-label={name}
          aria-pressed={performance === (i === 1)}
          data-hint={
            i === 1
              ? "Performance · Count tracks toward your live set history."
              : "Practice · Keep recording and saving Mark Mix without adding to live set history."
          }
          onClick={() => setPerformance(i === 1)}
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
        <p>
          {performance
            ? "Performance replays count toward live history and teach Selecta your doubles. Make clips afterwards."
            : "Practice stays out of live history. Mark Mix still counts."}
        </p>
        <p>
          {open
            ? "Changes apply to your next recording."
            : "Record starts immediately when you press it. Choose what this computer saves."}
        </p>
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
        <p>
          Save the master output without headphone cue. Listen later even if a
          friend’s tracks are missing.
        </p>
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
        <p>
          Review timing, controls, measured levels and overlaps. To recreate the
          audio, keep the original tracks.
        </p>
        {external && (
          <p className="amber">
            A line or microphone input is connected. Only the WAV can capture
            its sound. Disconnect it for replay.
          </p>
        )}
        <div className="line">
          <span className="grow" />
          <button className="primary" data-id="recording-done" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Pop>
  );
}
