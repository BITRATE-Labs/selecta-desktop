import { useEffect, useState } from "react";
import { clock, complain, send } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
const storage = "selecta-desktop.recording-format";
const liveMode = "selecta-desktop.performance";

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
  const [performance, switchMode] = useState(() => {
    try {
      return localStorage.getItem(liveMode) === "1";
    } catch {
      return false;
    }
  });
  return {
    format,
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
export function RecordingSettings({
  format,
  change,
  performance,
  setPerformance,
  close,
  external,
}: ReturnType<typeof useRecordingFormat> & {
  close: () => void;
  external: boolean;
}) {
  const replay = format !== "audio",
    wav = format !== "replay";
  return (
    <Pop title="Recording settings" close={close}>
      <div className="capture">
        <div
          className="recordModes"
          role="group"
          aria-label="Recording controls"
        >
          <button
            data-id="record-practice"
            aria-pressed={!performance}
            onClick={() => setPerformance(false)}
          >
            Practice
          </button>
          <button
            data-id="record-performance"
            aria-pressed={performance}
            onClick={() => setPerformance(true)}
          >
            Performance
          </button>
        </div>
        <p>
          {performance
            ? "Flag moments during the set. Clip them later from Recordings."
            : "Flag a moment or trim a clip while recording."}
        </p>
        <p>
          Record starts immediately when you press it. Choose what this computer
          saves.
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
