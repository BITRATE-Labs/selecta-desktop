import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import {
  watchPendingStream,
  pendingStreamName,
  performanceMode,
  disarmStream,
  pendingStreamAlways,
  askBeforeStreaming,
} from "./performance-stream";
import { Pop } from "./widgets";
import { askToEnd } from "./end-request";
import { Icon } from "./icons";
import {
  OnPerformance,
  selectPerformance,
  streamPolicy,
  type Policy,
} from "./perform-live";
import { destinationName } from "./destinations";
import { control, readObs, useVisualOutput } from "./obs-connect";
import type { Venue } from "./visual-show";
import {
  type Profile,
  type Report,
  broadcast,
  onAir,
  startStage,
  transmit,
  useBroadcast,
  useBroadcastState,
} from "./broadcast";
import {
  defaultStreamFps,
  defaultVideoRate,
  streamFrameRates,
  videoRates,
} from "./stage-delivery";
import { browserStreamPanel } from "./stream-platform";
import { StreamPreview } from "./stream-preview";
import "./streaming.css";

const labels = {
  armed: "Auto",
  ready: "Ready",
  starting: "Starting",
  live: "Live",
  reconnecting: "Reconnecting",
  failed: "Stopped",
  stopped: "Stopped",
  unknown: "Check stream",
};
type Run = (task: () => Promise<void>) => void;
type Page = "pick" | "new" | "edit" | "forget" | "confirm";

export function BroadcastButton({
  compact,
  open,
}: {
  compact?: boolean;
  open: () => void;
}) {
  const queued = useSyncExternalStore(watchPendingStream, pendingStreamName);
  const reported = useBroadcastState();
  const mode = useSyncExternalStore(watchPendingStream, performanceMode);
  const state =
    reported ?? (mode === "always" ? "armed" : queued ? "ready" : undefined);
  if (
    (compact && !state) ||
    (!browserStreamPanel && !("__TAURI_INTERNALS__" in window))
  )
    return null;
  const name = browserStreamPanel ? "Stream" : "VRCDN";
  return (
    <>
      <button
        type="button"
        data-agent-secret
        data-id={compact ? "cast-live" : "cast-open"}
        className="castButton"
        data-state={state}
        data-hint={
          state === "armed"
            ? "Go live when you switch to Performance"
            : state === "ready"
              ? "Ask before going live on Performance"
              : undefined
        }
        aria-label={state ? name + " · " + labels[state] : name}
        onClick={open}
      >
        {name}
        {state && " · " + labels[state]}
      </button>
      {onAir() && (
        <button
          type="button"
          data-id="end-stream"
          data-agent-secret
          className="castEnd"
          aria-label="Stop streaming"
          data-hint="Stop streaming"
          onClick={askToEnd}
        >
          <Icon name="close" size={22} />
        </button>
      )}
    </>
  );
}

function quality(kbps: number) {
  return (kbps === 5000 ? "1080p" : "720p") + " · " + kbps + " kbps";
}

type FormProps = {
  initial?: Profile;
  venue: Venue;
  busy: boolean;
  run: Run;
  saved: (data: { profiles: Profile[]; id: number }) => Promise<void>;
  cancel?: () => void;
};
function EditProfile({ initial, venue, busy, run, saved, cancel }: FormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [layout, setLayout] = useState(initial?.venue ?? venue);
  const [kbps, setRate] = useState(initial?.kbps ?? defaultVideoRate);
  const [fps, setFps] = useState(initial?.fps ?? defaultStreamFps);
  const secret = useRef<HTMLInputElement>(null);
  function save() {
    const input = secret.current;
    if (!input) return;
    const key = input.value.trim();
    input.value = "";
    const profile = {
      id: initial?.id,
      name: name.trim(),
      venue: layout,
      kbps,
      fps,
      ...(key && { key }),
    };
    run(async () => saved(await broadcast("save", { profile })));
  }
  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) save();
      }}
    >
      <h3>{initial ? "Edit profile" : "New profile"}</h3>
      <label>
        Name
        <input
          data-id="cast-name"
          autoComplete="off"
          required
          maxLength={48}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        Stream key
        <input
          data-id="cast-key"
          type="password"
          ref={secret}
          maxLength={2048}
          spellCheck={false}
          autoComplete="new-password"
          required={!initial}
          placeholder={
            initial ? "Leave blank to keep your key" : "Paste your VRCDN key"
          }
        />
      </label>
      <label>
        Picture
        <select
          data-id="cast-venue"
          value={layout}
          onChange={(e) => {
            const next = e.target.value as Venue;
            if (next === "simple" && kbps === 5000) setRate(defaultVideoRate);
            setLayout(next);
          }}
        >
          <option value="simple">{destinationName.simple}</option>
          <option value="orbit">{destinationName.orbit}</option>
        </select>
      </label>
      <label>
        Quality
        <select
          data-id="cast-rate"
          value={kbps}
          onChange={(e) => setRate(Number(e.target.value))}
        >
          {videoRates
            .filter((r) => r !== 5000 || layout === "orbit")
            .map((r) => (
              <option key={r} value={r}>
                {quality(r)}
              </option>
            ))}
        </select>
      </label>
      <label>
        Frame rate
        <select
          data-id="cast-fps"
          value={fps}
          onChange={(e) => setFps(Number(e.target.value))}
        >
          {streamFrameRates.map((rate) => (
            <option key={rate} value={rate}>
              {rate} fps
            </option>
          ))}
        </select>
      </label>
      <p>Windows encrypts this profile for your account on this computer.</p>
      <div className="castActions">
        {cancel && (
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        )}
        <button
          data-id="cast-save"
          type="submit"
          disabled={busy || !name.trim()}
          className="castPrimary"
        >
          Save profile
        </button>
      </div>
    </form>
  );
}

function Spout({
  venue,
  run,
  busy,
}: {
  venue: Venue;
  run: Run;
  busy: boolean;
}) {
  const output = useVisualOutput();
  if (!output) return null;
  const own = output.always.includes(venue);
  const sender = output.senders.find((s) => s.venue === venue);
  const name = venue === "orbit" ? "Selecta Orbit" : "Selecta";
  const toggle = () =>
    run(async () => {
      if (!own) await startStage();
      await control("output", { venue, always: !own });
      await readObs();
    });
  return (
    <section className="castSpout">
      <label className="check">
        <input
          type="checkbox"
          data-id="cast-spout"
          disabled={busy}
          checked={own}
          onChange={toggle}
        />
        <span>Also send via Spout</span>
      </label>
      <p>
        {sender?.sending
          ? (own ? "Sending " : "Still in use by OBS · ") + name
          : own
            ? sender?.fault || "Starting " + name + "…"
            : "Send the picture to OBS as " +
              name +
              ", even when VRCDN is off."}
      </p>
    </section>
  );
}

function Time({ ms }: { ms: number }) {
  const seconds = Math.floor(ms / 1000);
  return (
    <>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </>
  );
}

function Meter({ report }: { report: Report }) {
  const t = report.transport;
  const waiting = t.state === "starting";
  return (
    <div className="castMeter">
      <strong>{labels[t.state]}</strong>
      {t.state === "live" && (
        <>
          <span>
            <Time ms={t.live_ms} />
          </span>
          <span>{t.kbps} kbps</span>
        </>
      )}
      {t.error && <p role="alert">{t.error}</p>}
      {waiting && <p>Preparing video and connecting to VRCDN…</p>}
      {t.state === "live" && report.age > 2000 && (
        <p role="alert">Waiting for video…</p>
      )}
      {!waiting && (
        <details>
          <summary>Stream health</summary>
          <p>
            Queue {t.queue_ms} ms · Reconnects {t.retries}
          </p>
          <p>
            Video frames skipped {report.skipped} · Dropped {t.video_dropped}
          </p>
          <p>
            Audio missed {report.missed * 10} ms · Packets dropped{" "}
            {t.audio_dropped} · Silence added {t.silence * 10} ms
          </p>
        </details>
      )}
    </div>
  );
}

function Program({ profile, audio }: { profile: Profile; audio?: number }) {
  return (
    <p className="castProgram">
      {destinationName[profile.venue]} · {quality(profile.kbps)} ·{" "}
      {profile.fps ?? defaultStreamFps} fps
      <br />
      Master audio · Stereo AAC · {audio ? audio + " kbps" : "320 kbps target"}
    </p>
  );
}

function ActiveStream({
  live,
  busy,
  stop,
}: {
  live: ReturnType<typeof useBroadcast>;
  busy: boolean;
  stop: () => void;
}) {
  const profile = live.report?.profile;
  return (
    <>
      {profile && (
        <>
          <h3>{profile.name}</h3>
          <Program
            profile={profile}
            audio={live.report?.transport.audio_kbps}
          />
        </>
      )}
      {live.uncertain ? (
        <p role="alert">Can’t check the stream. It may still be live.</p>
      ) : live.report ? (
        <Meter report={live.report} />
      ) : (
        <p>Starting…</p>
      )}
      <button
        className="castStop"
        data-id="cast-stop"
        disabled={busy}
        onClick={stop}
      >
        Stop VRCDN
      </button>
    </>
  );
}

export function StreamControls(props: { venue: Venue; close: () => void }) {
  const queued = useSyncExternalStore(watchPendingStream, pendingStreamName);
  const always = useSyncExternalStore(watchPendingStream, pendingStreamAlways);
  const Controls = browserStreamPanel ?? StreamPanel;
  const reported = useBroadcastState();
  if (!queued || reported) return <Controls {...props} />;
  return (
    <Pop title="Stream on Performance" close={props.close}>
      <div className="castPanel" data-agent-secret>
        <h3>{queued}</h3>
        <p>
          {always
            ? "Switching to Performance goes live with this profile while connected."
            : "Selecta will ask before going live when you switch to Performance."}
        </p>
        <div className="castActions">
          {always && (
            <button data-id="cast-ask" onClick={askBeforeStreaming}>
              Ask each time
            </button>
          )}
          <button data-id="cast-disarm" onClick={disarmStream}>
            Change profile
          </button>
          <button className="castPrimary" onClick={props.close}>
            Done
          </button>
        </div>
      </div>
    </Pop>
  );
}

export function StreamPanel({
  venue,
  close,
}: {
  venue: Venue;
  close: () => void;
}) {
  const live = useBroadcast();
  const [list, setList] = useState<Profile[]>();
  const [preference, selectedPolicy] = useState<Policy>();
  const [id, select] = useState(live.report?.profile.id);
  const [page, setPage] = useState<Page>("pick");
  const [pending, setPending] = useState(false);
  const [problem, warn] = useState("");
  const busy = pending || !!live.busy;
  const run: Run = async (task) => {
    if (busy) return;
    setPending(true);
    warn("");
    try {
      await task();
    } catch (error) {
      warn(String(error));
    } finally {
      setPending(false);
    }
  };
  useEffect(() => {
    let here = true;
    void Promise.all([broadcast<Profile[]>("list"), streamPolicy()]).then(
      ([rows, policy]) => {
        if (!here) return;
        setList(rows);
        select(policy.profile?.id);
        selectedPolicy(policy);
      },
      (error) => {
        if (here) warn(String(error));
      },
    );
    return () => {
      here = false;
    };
  }, []);
  const pick = (next: Page) => {
    setPage(next);
    warn("");
  };
  const home = () => pick("pick");
  const selected = list?.find((p) => p.id === id) ?? list?.[0];
  const active = onAir();
  // A lost start reply can leave a sender active before we know its profile.
  // The first saved profile is only a default for the picker.
  const profile = active ? live.report?.profile : selected;
  function prefer(id: number, mode: "ask" | "off") {
    run(async () => {
      const next = await selectPerformance(id, mode);
      selectedPolicy(next);
      select(id);
    });
  }
  function stop() {
    askToEnd();
    home();
  }

  function content() {
    if (active) return <ActiveStream live={live} busy={busy} stop={stop} />;
    if (!list) return problem ? null : <p>Loading profiles…</p>;
    if (!profile || page === "new" || page === "edit")
      return (
        <EditProfile
          initial={page === "edit" ? profile : undefined}
          venue={venue}
          busy={busy}
          run={run}
          saved={async (next) => {
            setList(next.profiles);
            selectedPolicy(undefined);
            select(next.id);
            home();
            selectedPolicy(await streamPolicy());
          }}
          cancel={profile ? home : undefined}
        />
      );
    if (page === "forget")
      return (
        <>
          <h3>Remove {profile.name}?</h3>
          <p>
            This deletes the profile and its saved stream key from this
            computer.
          </p>
          <div className="castActions">
            <button disabled={busy} onClick={home}>
              Cancel
            </button>
            <button
              data-id="cast-remove"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  setList(await broadcast("forget", { id: profile.id }));
                  selectedPolicy(await streamPolicy());
                  select(undefined);
                  home();
                })
              }
            >
              Remove profile
            </button>
          </div>
        </>
      );
    if (page === "confirm")
      return (
        <>
          <h3>Go live with {profile.name}?</h3>
          <StreamPreview venue={profile.venue} />
          <Program profile={profile} />
          <p>
            Check the live picture first. A window capture can show private
            text. VRCDN receives your stream key and media over unencrypted
            RTMP.
          </p>
          <div className="castActions">
            <button disabled={busy} onClick={home}>
              Cancel
            </button>
            <button
              data-id="cast-confirm"
              className="castPrimary"
              disabled={busy}
              onClick={(e) => {
                if (e.nativeEvent.isTrusted)
                  run(async () => {
                    await transmit(profile.id);
                    home();
                  });
              }}
            >
              Go live
            </button>
          </div>
        </>
      );
    return (
      <>
        <label>
          Profile
          <select
            data-id="cast-profile"
            value={profile.id}
            disabled={busy}
            onChange={(e) =>
              prefer(
                Number(e.target.value),
                preference?.mode === "off" ? "off" : "ask",
              )
            }
          >
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div className="castActions">
          <button
            data-id="cast-new"
            disabled={busy}
            onClick={() => pick("new")}
          >
            New
          </button>
          <button
            data-id="cast-edit"
            disabled={busy}
            onClick={() => pick("edit")}
          >
            Edit
          </button>
          <button
            data-id="cast-forget"
            disabled={busy}
            onClick={() => pick("forget")}
          >
            Remove
          </button>
        </div>
        <Program profile={profile} />
        <OnPerformance
          policy={preference}
          busy={busy}
          choose={(mode) => prefer(profile.id, mode)}
        />
        <button
          className="castPrimary"
          data-id="cast-review"
          disabled={busy}
          onClick={() => pick("confirm")}
        >
          Go live…
        </button>
      </>
    );
  }
  return (
    <Pop title="VRCDN" close={close}>
      <div className="castPanel" data-agent-secret>
        {live.report?.transport.state === "failed" && (
          <p role="alert">{live.report.transport.error}</p>
        )}
        {content()}
        {problem && <p role="alert">{problem}</p>}
        {page === "pick" && profile && (
          <Spout venue={profile.venue} run={run} busy={busy} />
        )}
      </div>
    </Pop>
  );
}
