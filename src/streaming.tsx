import { useState, useEffect, useSyncExternalStore } from "react";
import { Empty } from "./empty";
import {
  watchPendingStream,
  pendingStreamName,
  performanceMode,
  performanceName,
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
  defaultRate,
  outputName,
  outputsOf,
  programLine,
  quality,
  services,
  streamName,
  transportOf,
  type Output,
  type Service,
} from "./stream-services";
import {
  type Profile,
  type Report,
  type Transport,
  broadcast,
  onAir,
  startStage,
  transmit,
  useBroadcast,
  useBroadcastName,
  useBroadcastState,
} from "./broadcast";
import {
  defaultStreamFps,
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
  const live = useBroadcastName();
  const chosen = useSyncExternalStore(watchPendingStream, performanceName);
  const mode = useSyncExternalStore(watchPendingStream, performanceMode);
  const state =
    reported ?? (mode === "always" ? "armed" : queued ? "ready" : undefined);
  if (
    (compact && !state) ||
    (!browserStreamPanel && !("__TAURI_INTERNALS__" in window))
  )
    return null;
  const name = browserStreamPanel ? "Stream" : live || chosen || "Stream";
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
        <b className="castName">{name}</b>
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
          <Icon name="stop" size={15} fill />
        </button>
      )}
    </>
  );
}

type FormProps = {
  initial?: Profile;
  venue: Venue;
  busy: boolean;
  run: Run;
  saved: (data: { profiles: Profile[]; id: number }) => Promise<void>;
  cancel?: () => void;
};
type Draft = Output & { row: number };
const id = (name: string, index: number) =>
  "cast-" + name + (index ? "-" + (index + 1) : "");

/** The key stays in its field. Nothing else on the page reads it. */
function EditOutput({
  output,
  index,
  used,
  saved,
  change,
  remove,
}: {
  output: Draft;
  index: number;
  used: Service[];
  saved: boolean;
  change: (next: Draft) => void;
  remove?: () => void;
}) {
  const { service, server, row } = output;
  return (
    <div className="castOutput">
      <label>
        Service
        <select
          data-id={id("service", index)}
          value={service}
          onChange={(e) => {
            const next = e.target.value as Service;
            change({ row, service: next, server: services[next].start });
          }}
        >
          {(Object.keys(services) as Service[]).map((s) => (
            <option
              key={s}
              value={s}
              disabled={s !== service && s !== "custom" && used.includes(s)}
            >
              {services[s].name}
            </option>
          ))}
        </select>
      </label>
      {remove && (
        <button
          type="button"
          className="castRemove"
          data-id={id("drop", index)}
          aria-label={"Remove " + services[service].name}
          data-hint={"Remove " + services[service].name}
          onClick={remove}
        >
          <Icon name="close" size={16} />
        </button>
      )}
      {server !== undefined && (
        <label>
          Address
          <input
            data-id={id("server", index)}
            autoComplete="off"
            spellCheck={false}
            required
            maxLength={512}
            placeholder="rtmps://server/app"
            value={server}
            onChange={(e) => change({ ...output, server: e.target.value })}
          />
        </label>
      )}
      <label>
        Stream key
        <input
          // A key typed for one service is never kept for another.
          key={service}
          data-id={id("key", index)}
          name={"key" + row}
          type="password"
          maxLength={2048}
          spellCheck={false}
          autoComplete="new-password"
          required={!saved}
          placeholder={
            saved
              ? "••••••••••••"
              : service === "custom"
                ? "Paste your stream key"
                : "Paste your " + services[service].name + " key"
          }
        />
      </label>
    </div>
  );
}

function EditProfile({ initial, venue, busy, run, saved, cancel }: FormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [layout, setLayout] = useState(initial?.venue ?? venue);
  const [picked, setRate] = useState(initial?.kbps);
  const [fps, setFps] = useState(initial?.fps ?? defaultStreamFps);
  const before = initial ? outputsOf(initial) : [];
  const [outputs, setOutputs] = useState<Draft[]>(() =>
    (initial ? before : [{ service: "vrcdn" } as Output]).map((o, row) => ({
      ...o,
      row,
    })),
  );
  const used = outputs.map((o) => o.service);
  const kbps = picked ?? defaultRate(outputs);
  function save(form: HTMLFormElement) {
    const typed = new FormData(form);
    const profile = {
      id: initial?.id,
      name: name.trim(),
      venue: layout,
      kbps,
      fps,
      outputs: outputs.map(({ service, server, row }) => {
        const key = String(typed.get("key" + row) ?? "").trim();
        return { service, server, ...(key && { key }) };
      }),
    };
    run(async () => saved(await broadcast("save", { profile })));
  }
  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) save(event.currentTarget);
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
      {outputs.map((output, index) => (
        <EditOutput
          key={output.row}
          output={output}
          index={index}
          used={used}
          saved={before.some(
            (o) => o.service === output.service && o.server === output.server,
          )}
          change={(next) =>
            setOutputs(outputs.map((o) => (o === output ? next : o)))
          }
          remove={
            outputs.length > 1
              ? () => setOutputs(outputs.filter((o) => o !== output))
              : undefined
          }
        />
      ))}
      <button
        type="button"
        className="castAdd"
        data-id="cast-add"
        onClick={() => {
          const service =
            (Object.keys(services) as Service[]).find(
              (s) => !used.includes(s),
            ) ?? "custom";
          const row = Math.max(...outputs.map((o) => o.row)) + 1;
          setOutputs([
            ...outputs,
            { row, service, server: services[service].start },
          ]);
        }}
      >
        Add service
      </button>
      <label>
        Picture
        <select
          data-id="cast-venue"
          value={layout}
          onChange={(e) => {
            const next = e.target.value as Venue;
            if (next === "simple" && kbps === 5000) setRate(undefined);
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
            : name}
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

function Health({
  report,
  outputs,
  names,
}: {
  report: Report;
  outputs: Transport[];
  names?: string[];
}) {
  const each: [string, (t: Transport) => string | number][] = [
    ["Queue", (t) => t.queue_ms + " ms"],
    ["Reconnects", (t) => t.retries],
    ["Video frames dropped", (t) => t.video_dropped],
    ["Audio packets dropped", (t) => t.audio_dropped],
  ];
  // The picture and the sound are made once, before they split up.
  const all: [string, string | number][] = [
    ["Video frames skipped", report.skipped],
    ["Audio missed", report.missed * 10 + " ms"],
    ["Silence added", report.transport.silence * 10 + " ms"],
  ];
  return (
    <details>
      <summary>Stream health</summary>
      <table>
        {names && (
          <thead>
            <tr>
              <td />
              {names.map((name, i) => (
                <th key={i} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {each.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {outputs.map((o, i) => (
                <td key={i}>{value(o)}</td>
              ))}
            </tr>
          ))}
          {all.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td colSpan={outputs.length}>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Meter({ report }: { report: Report }) {
  const t = report.transport;
  const names = outputsOf(report.profile).map((o) =>
    outputName(o, report.profile),
  );
  const outputs = report.outputs?.length ? report.outputs : [t];
  const several = names.length > 1 && outputs.length > 1;
  return (
    <div className="castMeter">
      <strong>{labels[t.state]}</strong>
      {t.state === "live" && (
        <>
          <span>
            <Time ms={t.live_ms} />
          </span>
          {!several && <span>{t.kbps} kbps</span>}
        </>
      )}
      {several && (
        <ul className="castOutputs">
          {outputs.map((o, i) => (
            <li key={i} data-state={o.state}>
              <span>{names[i]}</span>
              <span>{labels[o.state]}</span>
              <span>{o.state === "live" && o.kbps + " kbps"}</span>
            </li>
          ))}
        </ul>
      )}
      {(several ? outputs : [t]).map(
        (o, i) =>
          o.error && (
            <p key={i} role="alert">
              {o.error}
            </p>
          ),
      )}
      {t.state === "live" && report.age > 2000 && (
        <p role="alert">Waiting for video…</p>
      )}
      {t.state !== "starting" && (
        <Health
          report={report}
          outputs={outputs}
          names={several ? names : undefined}
        />
      )}
    </div>
  );
}

function Program({ profile, audio }: { profile: Profile; audio?: number }) {
  return (
    <div className="castProgram">
      {audio === undefined && (
        <ul className="castOutputs">
          {outputsOf(profile).map((o, i) => (
            <li key={i}>
              <span>{outputName(o, profile)}</span>
              <span>{transportOf(o)}</span>
            </li>
          ))}
        </ul>
      )}
      <p>
        {programLine(profile)}
        <br />
        Master audio · Stereo AAC ·{" "}
        {audio ? audio + " kbps" : "320 kbps target"}
      </p>
    </div>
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
            audio={live.report?.transport.audio_kbps ?? 0}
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
        Stop {profile ? streamName(profile) : "stream"}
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

/** Each destination can have been refused for its own reason. */
function Failed({ report }: { report: Report }) {
  const reasons = report.outputs?.flatMap((o) => o.error ?? []) ?? [];
  return [...new Set(reasons.length ? reasons : [report.transport.error])].map(
    (reason) => (
      <p key={reason} role="alert">
        {reason}
      </p>
    ),
  );
}

/** Stays until the stream is well again or the DJ closes it. */
export function StreamNotice() {
  const live = useBroadcast();
  const name = useBroadcastName();
  const state = useBroadcastState();
  const [lost, lose] = useState<Report>();
  const [closed, close] = useState<string>();
  const now = live.report;
  // A start that did not work leaves nothing on the native side.
  const report = now ?? (live.busy || live.uncertain ? undefined : lost);
  const stopped = !!report && report.transport.state === "failed";
  const trouble = !report
    ? undefined
    : stopped || state === "failed"
      ? "stopped"
      : state === "reconnecting"
        ? "reconnecting"
        : state === "live" && report.age > 5000
          ? "picture stopped"
          : undefined;
  useEffect(() => {
    if (now) lose(undefined);
  }, [now]);
  useEffect(() => {
    if (!trouble) close(undefined);
  }, [trouble]);
  if (!report || !trouble || closed === trouble) return null;
  const again = () =>
    transmit(report.profile.id).catch((error) => {
      const outputs = undefined;
      const transport = { ...report.transport, error: String(error) };
      lose({ ...report, outputs, transport });
    });
  return (
    <div
      className="recordStopped streamNotice"
      data-id="stream-notice"
      data-state={trouble}
      data-agent-secret
    >
      <strong role="alert">
        {(name ?? streamName(report.profile)) + " " + trouble}
      </strong>
      {trouble === "stopped" && (
        <div>
          <Failed report={report} />
        </div>
      )}
      {stopped && (
        <button className="castPrimary" data-id="stream-again" onClick={again}>
          Go live
        </button>
      )}
      <button
        className="bare"
        data-id="stream-notice-close"
        aria-label="Close"
        onClick={() => close(trouble)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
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
    if (!list)
      return problem ? null : (
        <Empty small state="busy" name="Loading profiles…" />
      );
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
            This deletes the profile and its saved stream keys from this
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
    <Pop title="Stream" close={close}>
      <div className="castPanel" data-agent-secret>
        {live.report?.transport.state === "failed" && (
          <Failed report={live.report} />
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
