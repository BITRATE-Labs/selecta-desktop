import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { activeBrowserTake, askToEnd } from "../../src/end-request";
import { onAir } from "../../src/broadcast";
import { getSetting } from "../../src/settings-store";
import { localStorage } from "../../src/window-storage";
import { labelSet } from "../../src/session-label";
import { send, type Library } from "../../src/api";
import { AudioTracklist } from "../../src/wav-review";
import { takeTitle } from "../../src/recording-title";
import { browserTimeline, recordingMeta } from "./record-tracklist";
import { DialogClose, useDismissal } from "../../src/modal";
import { browserMusic } from "../../src/browser-music";
import { Icon } from "../../src/icons";
import {
  append,
  listTakes,
  openTakes,
  readTake,
  removeTake,
  type Take,
} from "./record-store";
import recorderUrl from "./record-worklet.ts?worker&url";
import "./recorder.css";
import type { BrowserOutputs } from "./browser-outputs";
import type { Monitor } from "./record-monitor";

function time(seconds: number) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}
const leave = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = true;
};

export let recordingActive = false;
export let playingRecording = false;

// Only attach the URL once Web Audio has taken ownership. A failed or
// disconnected monitor must never send a recording to the browser default.
function recordingMonitor(ctx: AudioContext, desk: AudioWorkletNode) {
  const sources = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();
  let ticket = 0;
  let stop: (() => void) | undefined;
  let play: ((expected: { separate: boolean }) => void) | undefined;
  const monitor = {
    output: { separate: false },
    stop: () => stop?.(),
    attach(player: HTMLAudioElement, url: string, fail: (why: string) => void) {
      let input: MediaElementAudioSourceNode;
      try {
        input = sources.get(player) ?? ctx.createMediaElementSource(player);
        sources.set(player, input);
      } catch {
        fail("Preview unavailable. You can still download this recording.");
        return;
      }
      let active = 0;
      function pause() {
        if (active) {
          playingRecording = false;
          active = 0;
          input.disconnect();
          desk.port.postMessage({
            type: "monitor",
            ticket: 0,
            phones: false,
          } satisfies Monitor);
        }
        player.pause();
      }
      function blocked({ data }: MessageEvent) {
        if (data.type === "monitor-stop" && active && data.ticket === active) {
          pause();
          fail(
            "Use separate headphones or stop the mix and leave the room to preview.",
          );
        }
      }
      stop = pause;
      desk.port.addEventListener("message", blocked);
      desk.port.start();
      player.addEventListener("pause", pause);
      player.disableRemotePlayback = true;
      player.src = url;
      play = (expected) => {
        if (player.paused || active) return;
        if (
          expected !== monitor.output ||
          (recordingActive && !expected.separate)
        ) {
          pause();
          fail("Check the preview output and press Play again.");
          return;
        }
        fail("");
        const request = ++ticket;
        active = request;
        playingRecording = true;
        try {
          input.connect(desk);
          desk.port.postMessage({
            type: "monitor",
            ticket: active,
            phones: expected.separate,
          } satisfies Monitor);
          void ctx.resume().catch(() => {
            if (active === request) pause();
          });
        } catch {
          pause();
          fail("Could not open the preview output.");
        }
      };
      return () => {
        pause();
        stop = undefined;
        play = undefined;
        desk.port.removeEventListener("message", blocked);
        player.removeEventListener("pause", pause);
        player.removeAttribute("src");
        player.load();
      };
    },
    play: (expected: { separate: boolean }) => play?.(expected),
  };
  return monitor;
}

export function installRecorder(
  ctx: AudioContext,
  source: AudioWorkletNode,
  stopPreviews: () => Promise<void>,
  routes: Pick<BrowserOutputs, "onMonitorChange">,
) {
  let db: IDBDatabase | undefined;
  const store = async () => (db ??= await openTakes());
  let module: Promise<void> | undefined;
  let sink: AudioWorkletNode | undefined;
  const monitor = recordingMonitor(ctx, source);
  let status = {
    busy: false,
    active: false,
    seconds: 0,
    review: undefined as string | undefined,
    flags: 0,
    error: "",
    output: monitor.output,
  };
  routes.onMonitorChange = (separate) => {
    monitor.stop();
    monitor.output = { separate };
    update({ output: monitor.output });
  };
  const listeners = new Set<() => void>();
  const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  };
  function update(fields: Partial<typeof status>) {
    status = { ...status, ...fields };
    recordingActive = status.active || status.busy;
    listeners.forEach((notify) => notify());
  }
  let acknowledge: ((error: string) => void) | undefined;
  function finish(error = "") {
    activeBrowserTake();
    acknowledge?.(error);
    acknowledge = undefined;
    if (sink) {
      // Storage failures can end the take before the user presses Stop.
      // Tell the processor to release its render callback in that case too.
      sink.port.postMessage("stop");
      source.disconnect(sink);
      sink.port.close();
      sink = undefined;
    }
    window.removeEventListener("beforeunload", leave);
    update({ busy: false, active: false, error, seconds: 0, flags: 0 });
  }
  function stop() {
    if (!sink || status.busy) return;
    update({ busy: true });
    sink.port.postMessage("stop");
  }
  async function start() {
    if (status.busy || status.active) return;
    if (!monitor.output.separate) monitor.stop();
    update({ busy: true, error: "" });
    try {
      await ctx.resume();
      const database = await store();
      await (module ??= ctx.audioWorklet.addModule(recorderUrl));
      await stopPreviews();
      const node = new AudioWorkletNode(ctx, "selecta-record", {
        numberOfOutputs: 0,
        channelCount: 2,
        channelCountMode: "explicit",
      });
      const take: Take = {
        id: crypto.randomUUID(),
        started: Date.now(),
        frames: 0,
        rate: ctx.sampleRate,
        flags: [],
        complete: false,
      };
      let pending = 0;
      function failed() {
        if (sink === node)
          finish(
            "Recording stopped. Check free space and open Recordings for saved audio.",
          );
      }
      node.onprocessorerror = failed;
      node.port.onmessage = ({ data }) => {
        if (sink !== node) return;
        if (data.flag !== undefined) {
          take.flags.push(data.flag);
          update({ flags: take.flags.length });
          return;
        }
        take.frames += data.bytes.byteLength / 4;
        take.complete = data.done;
        if (!take.frames && data.done) {
          finish("No audio was recorded.");
          return;
        }
        update({ seconds: take.frames / take.rate });
        if (++pending > 8) {
          failed();
          return;
        }
        try {
          void append(database, take, data.bytes).then(() => {
            pending--;
            if (data.done && sink === node) {
              const limit = !status.busy;
              finish();
              try {
                labelSet(
                  localStorage,
                  recordingMeta(take),
                  getSetting("record.performance") ? "Performance" : "Practice",
                  true,
                );
                if (limit)
                  update({ error: "Recording saved at the WAV size limit." });
              } catch {
                update({
                  error: "Recording saved. Couldn’t save the set label.",
                });
              }
            }
          }, failed);
        } catch {
          failed();
        }
      };
      // The other outputs include local volume, EQ and cue.
      source.connect(node, 2, 0);
      sink = node;
      const sample = browserTimeline(take, ctx.currentTime);
      activeBrowserTake({
        sample: (s) => sample(s, ctx.currentTime),
        finish: () =>
          new Promise<void>((resolve, reject) => {
            if (sink !== node || status.busy)
              return reject(Error("The recording has changed."));
            acknowledge = (error) => (error ? reject(Error(error)) : resolve());
            stop();
          }),
        review: () => update({ review: take.id }),
      });
      window.addEventListener("beforeunload", leave);
      update({ busy: false, active: true });
    } catch {
      module = undefined;
      finish(
        "Could not start recording. Check audio and browser storage permissions.",
      );
    }
  }
  function Recorder() {
    const state = useSyncExternalStore(subscribe, () => status);
    const open = state.review !== undefined;
    return (
      <>
        <button
          className={"captureButton" + (state.active ? " recording" : "")}
          data-id="web-record"
          disabled={state.busy}
          onClick={
            state.active
              ? () =>
                  onAir() || getSetting("record.performance")
                    ? askToEnd()
                    : stop()
              : start
          }
        >
          <Icon name={state.active ? "stop" : "rec"} size={14} fill />{" "}
          {state.active ? "Stop " + time(state.seconds) : "Record"}
        </button>
        {state.active ? (
          <button
            disabled={state.busy}
            onClick={() => sink?.port.postMessage("flag")}
            data-id="web-flag"
          >
            Flag {state.flags || ""}
          </button>
        ) : (
          <button
            className="bare"
            data-id="web-takes"
            aria-label="Browser recordings"
            onClick={() => update({ review: "" })}
          >
            <Icon name="folder" />
          </button>
        )}
        {open && (
          <Review
            store={store}
            requested={state.review}
            close={() => update({ review: undefined })}
            monitor={monitor}
            output={state.output}
          />
        )}
        {state.error && (
          <button
            role="alert"
            className="webRecordError"
            onClick={() => update({ error: "" })}
          >
            {state.error} ×
          </button>
        )}
      </>
    );
  }
  browserMusic.selectaRecorder = Recorder;
  return stop;
}

function Review({
  requested,
  store,
  close,
  monitor,
  output,
}: {
  requested?: string;
  store: () => Promise<IDBDatabase>;
  close: () => void;
  monitor: ReturnType<typeof recordingMonitor>;
  output: { separate: boolean };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [takes, set] = useState<Take[]>([]);
  const [id, choose] = useState("");
  const [lib, library] = useState<Library>();
  const [url, play] = useState("");
  const [error, fail] = useState("");
  useDismissal(dialog, close);
  const current = takes.find((t) => t.id === id);
  useLayoutEffect(() => {
    if (audio.current && url) return monitor.attach(audio.current, url, fail);
  }, [monitor, url]);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    void store()
      .then(listTakes)
      .then(
        (rows) => {
          set(rows);
          choose(
            requested && rows.some((t) => t.id === requested)
              ? requested
              : (rows[0]?.id ?? ""),
          );
          if (rows.some((t) => t.passages?.length))
            void send<Library>("library").then(library, () =>
              fail("Couldn’t read track details."),
            );
        },
        () => fail("Could not open browser recordings."),
      );
    return () => modal.close();
  }, [store, requested]);
  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    let link = "";
    void store()
      .then((db) => readTake(db, current))
      .then(
        (blob) => {
          if (cancelled) return;
          link = URL.createObjectURL(blob);
          play(link);
        },
        () => {
          if (!cancelled) fail("Could not open this recording.");
        },
      );
    return () => {
      cancelled = true;
      if (link) URL.revokeObjectURL(link);
    };
  }, [current, store]);
  function select(next: string) {
    fail("");
    play("");
    choose(next);
  }
  async function remove() {
    if (
      !current ||
      !confirm("Delete this recording and its flags from this browser?")
    )
      return;
    try {
      await removeTake(await store(), current.id);
      const rest = takes.filter((t) => t !== current);
      set(rest);
      select(rest[0]?.id ?? "");
    } catch {
      fail("Could not delete this recording.");
    }
  }
  return (
    <dialog
      className="webRecordings"
      ref={dialog}
      aria-label="Browser recordings"
    >
      <header>
        <strong>Browser recordings</strong>
        <DialogClose close={close} />
      </header>
      {error && <p role="alert">{error}</p>}
      {!takes.length ? (
        <p>No recordings</p>
      ) : (
        <>
          <select
            aria-label="Recording"
            value={id}
            onChange={(e) => select(e.target.value)}
          >
            {takes.map((t) => (
              <option key={t.id} value={t.id}>
                {takeTitle(recordingMeta(t)) ||
                  new Date(t.started).toLocaleString()}{" "}
                · {time(t.frames / t.rate)}
                {!t.complete ? " · Incomplete" : ""}
              </option>
            ))}
          </select>
          <small>Clearing site data deletes these recordings.</small>
          {url && current && (
            <>
              <span data-id="record-output" id="record-output" role="status">
                {output.separate
                  ? "Preview on headphones"
                  : "Preview on main output when idle"}
              </span>
              <audio
                controls
                aria-label="Recording preview"
                aria-describedby="record-output"
                controlsList="noremoteplayback"
                onPlay={() => monitor.play(output)}
                ref={audio}
                onError={() =>
                  fail("Could not play this recording. Try downloading it.")
                }
              />
              <div>
                {current.flags.map(
                  (f, i) =>
                    f <= current.frames && (
                      <button
                        key={i}
                        onClick={() => {
                          audio.current!.currentTime = f / current.rate;
                        }}
                      >
                        Flag {i + 1} · {time(f / current.rate)}
                      </button>
                    ),
                )}
              </div>
              <a
                href={url}
                download={
                  "Selecta-" +
                  new Date(current.started).toISOString().replaceAll(":", "-") +
                  ".wav"
                }
              >
                Download WAV
              </a>
            </>
          )}
          {current && (
            <AudioTracklist
              key={current.id}
              take={recordingMeta(current)}
              lib={lib ?? { songs: [] }}
              jump={(frame) => {
                if (audio.current) audio.current.currentTime = frame / 48000;
              }}
            />
          )}
          <button onClick={remove}>Delete recording</button>
        </>
      )}
    </dialog>
  );
}
