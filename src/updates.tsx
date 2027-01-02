import { DataLocation } from "./build-status";
import { version } from "../package.json";
import { SelectaMark } from "./selecta-mark";
import { localStorage } from "./window-storage.ts";
import { touchSetting } from "./settings-store";
import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import {
  type BuildInfo,
  type Snapshot,
  complain,
  onSettingsChanged,
  send,
} from "./api";
import { Icon } from "./icons";
import { useBroadcastActive } from "./broadcast";
import { busyDesk, restartHold, transferHold } from "./update-approval";
import { inEmptyRoom, leaveAndRestart } from "./empty-room";
import { Pop } from "./widgets";
import "./updates.css";

export const modes = {
  auto: "Automatic",
  notify: "Notify me",
  off: "Off",
};
type Mode = keyof typeof modes;
export type UpdateState = {
  current: BuildInfo;
  configured: boolean;
  isolated: boolean;
  policy: Mode;
  update: {
    build: BuildInfo;
    compatible: boolean;
    digest: string;
    notes: string;
    bytes: number;
  } | null;
  /** A signed notice is waiting for quiet before an automatic transfer. */
  deferred: boolean;
  /** Verified locally. A room change still needs the DJ's approval. */
  downloaded: boolean;
  pending: boolean;
  checked: boolean;
  busy: boolean;
  /** Per cent, while an update downloads. */
  progress: number | null;
  /** What the desk does with the update now. */
  step?: "download" | "check" | "install" | null;
};
/** One press goes all the way to the new version. Closing the window leaves
 * it going, Cancel ends it. */
export type UpdateFlow = {
  digest: string;
  /** Why the download or the restart waits. */
  hold?: string;
  /** Seconds to the restart. */
  left?: number;
  error?: string;
};
function request(action: string, fields?: object) {
  return send<UpdateState>("updates", { action, ...fields });
}
let store: {
  state?: UpdateState;
  flow?: UpdateFlow;
  restarting: boolean;
  failure?: string;
} = {
  restarting: false,
};
const listeners = new Set<() => void>();
function put(next: Partial<typeof store>) {
  store = { ...store, ...next };
  listeners.forEach((f) => f());
}
let revision = 0;
function load(state: UpdateState) {
  ++revision;
  put({ state });
  return state;
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export const useUpdates = () => useSyncExternalStore(subscribe, () => store);
export const updateStatus = () => request("status");
async function refresh() {
  const ticket = ++revision;
  const state = await updateStatus();
  // A late progress read must not put a completed transfer back on screen.
  if (ticket === revision) load(state);
}
// A click on Update can join a download already in progress.
let task: Promise<UpdateState> | undefined;
/** Every window reads the store, so all of them follow the progress. */
function run(action: string, fields?: object) {
  // A change of policy can cancel a download.
  if (action === "policy" || action === "cancel")
    return request(action, fields).then(load);
  if (task)
    return Promise.reject(new Error("An update check is already in progress"));
  let timer = 0;
  if (action === "download" || action === "prepare") {
    if (store.state)
      load({
        ...store.state,
        busy: true,
        progress: action === "download" ? 0 : null,
      });
    timer = window.setInterval(() => void refresh().catch(() => {}), 250);
  }
  put({ failure: undefined });
  task = request(action, fields)
    .finally(() => {
      task = undefined;
      window.clearInterval(timer);
    })
    .then(load, async (e) => {
      await refresh().catch(() => {});
      throw e;
    });
  return task;
}
/** Only the launch lookup can open a dialog. Later releases use the title
 * bar, even if the first check was offline or the app stayed in focus. */
export function useUpdateCheck(quiet: boolean) {
  const { state } = useUpdates();
  const [launch, answer] = useState<{ digest?: string }>();
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const interval = 30 * 60e3;
    let next = 0;
    let timer = 0;
    const check = () => {
      const now = Date.now();
      window.clearTimeout(timer);
      if (now < next) {
        timer = window.setTimeout(check, next - now);
        return;
      }
      const first = !next;
      next = now + interval;
      timer = window.setTimeout(check, interval);
      if (task) return;
      void run("startup").then(
        (s) => {
          if (first)
            answer({
              digest: s.policy === "off" ? undefined : s.update?.digest,
            });
        },
        () => {
          if (first) answer({});
        },
      );
    };
    const focus = () => {
      if (!document.hidden) check();
    };
    check();
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    const off = onSettingsChanged(() => void refresh().catch(() => {}));
    return () => {
      off();
      window.clearTimeout(timer);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, []);
  // The notice is already in the window. Start the transfer separately,
  // including after playback, a recording or a room held it back.
  const download = quiet && !!launch && state?.deferred && state.update?.digest;
  useEffect(() => {
    if (!download) return;
    const start = () => {
      if (task) return;
      void run("download").catch(() => {
        if (
          store.state?.policy === "auto" &&
          store.state.update?.digest === download
        )
          put({ failure: "Download failed. Try again." });
      });
    };
    start();
    // The desk refuses while a room opens, which this window cannot see.
    const timer = window.setInterval(start, 10_000);
    return () => window.clearInterval(timer);
  }, [download]);
  return {
    updateAnswered: !!launch,
    updateFound:
      !!launch?.digest &&
      launch.digest === state?.update?.digest &&
      state.policy !== "off",
  };
}
const askKey = "selecta-update-ask";
export function asksAtLaunch() {
  try {
    return localStorage.getItem(askKey) !== "off";
  } catch {
    return false;
  }
}
function askAtLaunch(on: boolean) {
  try {
    const changed = asksAtLaunch() !== on;
    if (on) localStorage.removeItem(askKey);
    else localStorage.setItem(askKey, "off");
    if (changed) touchSetting("updates.ask");
  } catch (e) {
    complain(e);
  }
}
async function restart(digest: string, s: Snapshot) {
  put({ restarting: true, failure: undefined });
  const start = () => send("updates", { action: "restart", digest });
  try {
    if (inEmptyRoom(s.room) && !busyDesk(s)) await leaveAndRestart(start);
    else await start();
    // The usual close path, which looks at the decks once more.
    await invoke("caption", { action: "close" });
  } catch (e) {
    put({ restarting: false, failure: String(e) });
    return;
  }
  // Still here: the close guard kept the window open, or the restart failed.
  window.setTimeout(() => put({ restarting: false }), 4000);
}

/** Start the update on screen, or go on after a failure. */
export function startUpdate() {
  const digest = store.state?.update?.digest;
  if (digest) put({ flow: { digest }, failure: undefined });
}
function cancelUpdate() {
  put({ flow: undefined });
  // A finished download stays for the next press.
  if (!store.state?.pending)
    void run("cancel").catch((e) => put({ failure: String(e) }));
}
function patchFlow(patch: Partial<UpdateFlow>) {
  if (store.flow) put({ flow: { ...store.flow, ...patch } });
}
async function restartFlow(s: Snapshot) {
  const { flow } = store;
  if (!flow) return;
  await restart(flow.digest, s);
  const { failure } = store;
  // A close the DJ called off ends the update as well.
  put({
    failure: undefined,
    flow: failure
      ? { digest: flow.digest, error: "Restart failed: " + failure }
      : undefined,
  });
}

/** Carries the update from the press to the restart, also with its window
 * closed. `open` brings that window up for the countdown. */
export function useUpdateFlow(
  s: Snapshot | undefined,
  performing: boolean,
  open: () => void,
) {
  const { state, flow, restarting } = useUpdates();
  const streaming = useBroadcastActive();
  const latest = useRef(s);
  useEffect(() => {
    latest.current = s;
  });
  const ready = !!state?.pending;
  const active = !!s && !!flow && !flow.error && !restarting;
  const hold = !active
    ? ""
    : ready
      ? restartHold(s, streaming, performing)
      : transferHold(s, streaming);
  const digest = flow?.digest;
  const waits = useRef(hold);
  useEffect(() => {
    waits.current = hold;
    patchFlow({ hold });
  }, [hold, active]);
  useEffect(() => {
    // An automatic download on its way is this one.
    if (!active || ready || hold || task) return;
    run("prepare", { digest, duringSession: true }).catch((e) => {
      // A stream that starts holds the download back. It goes on afterwards.
      if (store.flow?.digest === digest && !waits.current)
        patchFlow({ error: String(e) });
    });
  }, [active, ready, hold, digest, state]);
  const counts = active && ready && !hold;
  useEffect(() => {
    if (!counts) return;
    open();
    let left = 5;
    patchFlow({ left });
    const timer = window.setInterval(() => {
      patchFlow({ left: --left });
      if (left) return;
      window.clearInterval(timer);
      void restartFlow(latest.current!);
    }, 1000);
    return () => {
      window.clearInterval(timer);
      patchFlow({ left: undefined });
    };
  }, [counts, open]);
}

const steps = [
  ["download", "Downloading", "Downloaded"],
  ["check", "Checking", "Checked"],
  ["install", "Installing", "Installed"],
] as const;
const megabytes = (bytes: number) => Math.round(bytes / 1e6);

/** Every step from the press to the new version. */
function UpdateSteps({
  s,
  state,
  flow,
  restarting,
  close,
}: {
  s: Snapshot;
  state: UpdateState;
  flow: UpdateFlow | undefined;
  restarting: boolean;
  close: () => void;
}) {
  const failed = ["Download", "Check", "Install", "Restart"].findIndex((name) =>
    flow?.error?.startsWith(name + " failed"),
  );
  const { pending } = state;
  const at =
    failed >= 0
      ? failed
      : pending
        ? steps.length
        : Math.max(
            0,
            steps.findIndex(([id]) => id === state.step),
          );
  const size = megabytes(state.update!.bytes);
  const share = pending || at ? 100 : (state.progress ?? 0);
  const counting = flow?.left != null || restarting;
  return (
    <div className="updatePanel" data-id="update-steps">
      <ol className="updateSteps">
        {steps.map(([id, name, done], i) => (
          <li
            key={id}
            data-step={id}
            data-state={
              i < at
                ? "done"
                : i > at || flow?.hold
                  ? "later"
                  : flow?.error
                    ? "failed"
                    : "now"
            }
          >
            {i < at ? done : (!i && !pending && flow?.hold) || name}
            {id === "download" && (
              <>
                <span>
                  {share < 100 && failed < 0
                    ? megabytes(state.update!.bytes * (share / 100)) + " of "
                    : ""}
                  {size} MB
                </span>
                {failed !== 0 && (
                  <progress max={100} value={share} aria-label="Download" />
                )}
              </>
            )}
          </li>
        ))}
        <li
          data-step="restart"
          data-state={
            failed === steps.length
              ? "failed"
              : counting
                ? "now"
                : pending
                  ? "next"
                  : "later"
          }
          role="status"
        >
          {restarting
            ? "Restarting…"
            : flow?.left != null
              ? "Restarting in " + flow.left
              : (pending && flow?.hold) || "Restart"}
        </li>
      </ol>
      {flow?.error && (
        <p role="alert" className="amber">
          {flow.error}
        </p>
      )}
      <div className="updateActions">
        <button
          className="bare"
          data-id="update-cancel-flow"
          disabled={restarting}
          onClick={() => {
            cancelUpdate();
            close();
          }}
        >
          Cancel
        </button>
        {flow?.left != null && (
          <button
            className="primary"
            data-id="update-restart-now"
            disabled={restarting}
            onClick={() => void restartFlow(s)}
          >
            Restart now
          </button>
        )}
        {flow?.error && (
          <button
            className="primary"
            data-id="update-again"
            onClick={startUpdate}
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

/** Opens by itself at launch, from the title bar and for the countdown. */
export function UpdateOffer({ s, close }: { s: Snapshot; close: () => void }) {
  const { state, flow, restarting, failure } = useUpdates();
  const gone =
    !state?.update || (state.policy === "off" && !state.pending && !flow);
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  if (!state?.update) return null;
  const { app } = state.update.build;
  if (flow || restarting)
    return (
      <Pop
        title={flow?.error ? "Update failed" : "Update to " + app}
        close={close}
        dismissal={restarting ? "locked" : undefined}
      >
        <UpdateSteps
          s={s}
          state={state}
          flow={flow}
          restarting={restarting}
          close={close}
        />
      </Pop>
    );
  const ready = state.pending;
  return (
    <Pop
      title={
        "Selecta " +
        app +
        (ready || state.downloaded ? " is ready to install" : " is available")
      }
      close={close}
    >
      <div className="updatePanel" data-id="update-offer">
        {state.update.notes && (
          <div className="updateDetail">
            <span>What’s new</span>
            <p>{state.update.notes}</p>
          </div>
        )}
        {!state.update.compatible && <OldRooms />}
        {failure && (
          <p role="alert" className="amber">
            {failure}
          </p>
        )}
        <div className="updateActions">
          <label className="check">
            <input
              type="checkbox"
              data-id="update-dont-ask"
              defaultChecked={!asksAtLaunch()}
              onChange={(e) => askAtLaunch(!e.target.checked)}
            />
            Don’t ask again
          </label>
          <button className="bare" onClick={close}>
            {ready ? "On next launch" : "Not now"}
          </button>
          <button
            className="primary"
            data-id="update-now"
            onClick={startUpdate}
          >
            {ready ? "Restart" : "Update and restart"}
          </button>
        </div>
      </div>
    </Pop>
  );
}
const OldRooms = () => (
  <p className="amber">
    Friends on the old version can’t join you until they update.
  </p>
);
type UpdateView = {
  state: UpdateState;
  streaming: boolean | undefined;
};

function UpdateDetails({ state, streaming }: UpdateView) {
  const { update } = state;
  if (!update)
    return state.checked ? (
      <div className="updateHeadline" data-id="update-current">
        <Icon name="check" />
        You’re up to date
      </div>
    ) : null;
  return (
    <div
      className="updateDetail"
      data-id={state.pending ? "update-ready" : "update-candidate"}
    >
      <div className="updateHeadline">
        <Icon name={state.pending ? "check" : "update"} size={19} />
        <strong>
          {state.pending
            ? "Ready for next launch"
            : "Version " +
              update.build.app +
              (state.downloaded ? " downloaded" : " available")}
        </strong>
      </div>
      <span>{(update.bytes / 1e6).toFixed(1)} MB</span>
      {update.notes && <p>{update.notes}</p>}
      {!update.compatible && <OldRooms />}
      {streaming && !state.pending && <p>Stop the stream before updating.</p>}
    </div>
  );
}

function UpdateActions({
  state,
  streaming,
  busy,
  start,
  update: go,
}: UpdateView & {
  busy: boolean;
  start: (op: string, fields?: object) => Promise<void>;
  update: () => void;
}) {
  const { update, pending } = state;
  const restartButton = update && (
    <button className="primary" data-id="update-restart" onClick={go}>
      {pending ? "Restart" : "Update and restart"}
    </button>
  );
  return (
    <div className="updateActions">
      {pending ? (
        <button
          data-id="update-cancel"
          disabled={busy}
          onClick={() => void start("cancel")}
        >
          Cancel update
        </button>
      ) : (
        <>
          <button
            data-id="update-check"
            disabled={busy}
            onClick={() => void start("check")}
          >
            Check now
          </button>
          {update && (
            <button
              data-id="update-prepare"
              disabled={busy || streaming !== false}
              onClick={() =>
                void start("prepare", {
                  digest: update.digest,
                  duringSession: true,
                })
              }
            >
              Update on next launch
            </button>
          )}
        </>
      )}
      {restartButton}
    </div>
  );
}

function UpdateOptions({
  state,
  streaming,
  action,
  start,
  update,
  restarting,
}: UpdateView & {
  action: string;
  start: (op: string, fields?: object) => Promise<void>;
  update: () => void;
  restarting: boolean;
}) {
  const busy = !!action || state.busy || restarting;
  return (
    <>
      {state.isolated && <small>Offline update test · Local files only</small>}
      <label>
        Updates
        <select
          data-id="update-policy"
          disabled={restarting || (!!action && action !== "prepare")}
          value={state.policy}
          onChange={(e) =>
            void start("policy", { policy: e.currentTarget.value })
          }
        >
          {(Object.keys(modes) as Mode[]).map((m) => (
            <option key={m} value={m}>
              {modes[m]}
            </option>
          ))}
        </select>
      </label>
      <UpdateDetails state={state} streaming={streaming} />
      {busy && state.progress != null && (
        <progress
          className="updateBar"
          max={100}
          value={state.progress}
          aria-label="Download"
        />
      )}
      <UpdateActions
        state={state}
        streaming={streaming}
        busy={busy}
        start={start}
        update={update}
      />
    </>
  );
}

export function AboutSelecta({
  close,
  notes,
  update,
  diagnostics,
  installed,
  dataFolder,
}: {
  close: () => void;
  notes: () => void;
  update: () => void;
  diagnostics: () => void;
  installed: boolean;
  dataFolder?: string;
}) {
  const desktop = "__TAURI_INTERNALS__" in window;
  const { state, restarting, failure } = useUpdates();
  const streaming = useBroadcastActive();
  const [action, working] = useState("");
  const [error, warn] = useState("");
  const [linkError, setLinkError] = useState("");
  useEffect(() => {
    if (desktop) void refresh().catch((e) => warn(String(e)));
  }, [desktop]);
  async function start(op: string, fields?: object) {
    warn("");
    working(op);
    await run(op, fields).catch((e) => warn(String(e)));
    working("");
  }
  async function openRepository() {
    setLinkError("");
    await send("repository_page").catch((e) => setLinkError(String(e)));
  }
  const message = error || failure;
  return (
    <Pop
      title="About Selecta"
      close={close}
      closeId="about-close"
      dismissal={restarting ? "locked" : undefined}
      scrollBody
    >
      <section className="updatePanel">
        <div className="updateBuilds" data-id="update-build">
          <SelectaMark className="aboutMark" />
          <div>
            <span>
              {desktop ? "Selecta for Windows" : "Selecta for the web"}
            </span>
            <strong>Version {state?.current?.app ?? version}</strong>
          </div>
          <button
            type="button"
            data-id="about-notes"
            className="bare"
            onClick={notes}
          >
            What’s new
          </button>
        </div>
        <div className="aboutLinks">
          <button
            type="button"
            data-id="about-repository"
            className="bare"
            onClick={openRepository}
          >
            Selecta on GitHub <Icon name="outbound" size={15} />
          </button>
          {desktop && (
            <button
              type="button"
              data-id="about-diagnostics"
              className="bare"
              onClick={diagnostics}
            >
              <Icon name="waves" size={16} /> Diagnostics…
            </button>
          )}
        </div>
        {linkError && (
          <p role="alert" className="amber">
            {linkError}
          </p>
        )}
        <DataLocation path={dataFolder} />
        {desktop &&
          state &&
          (state.configured ? (
            <UpdateOptions
              update={update}
              restarting={restarting}
              state={state}
              streaming={streaming}
              action={action}
              start={start}
            />
          ) : (
            <div className="updateDetail" data-id="update-offline">
              <div className="updateHeadline">
                <Icon name="shield" />
                <strong>Manual updates only</strong>
              </div>
              <p>
                {installed
                  ? "Run the newer installer"
                  : "Keep the Data folder. It holds your library and recordings."}
              </p>
            </div>
          ))}
        {message && (
          <p role="alert" className="amber">
            {message}
          </p>
        )}
      </section>
    </Pop>
  );
}
