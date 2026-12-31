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
import { restartWarning, updateButton } from "./shell-rules";
import { acceptUpdate, localSession, updateBlock } from "./update-approval";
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
};
function request(action: string, fields?: object) {
  return send<UpdateState>("updates", { action, ...fields });
}
let store: { state?: UpdateState; restarting: boolean; failure?: string } = {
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
    timer = window.setInterval(() => void refresh().catch(() => {}), 400);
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
    if (!download || task) return;
    void run("download").catch(() => {
      if (
        store.state?.policy === "auto" &&
        store.state.update?.digest === download
      )
        put({ failure: "Download failed. Try again." });
    });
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
async function restart(
  digest: string,
  s: Snapshot,
  endSession?: ReturnType<typeof localSession>,
) {
  put({ restarting: true, failure: undefined });
  const start = (endSession?: ReturnType<typeof localSession>) =>
    send("updates", { action: "restart", digest, endSession });
  try {
    // Leaving ends what plays, so only what the DJ confirmed may be playing.
    if (inEmptyRoom(s.room) && sameSession(localSession(s), endSession))
      await leaveAndRestart(start);
    else await start(endSession);
    // The usual close path: the room clock guard and recording flush.
    await invoke("caption", { action: "close" });
  } catch (e) {
    put({ restarting: false, failure: String(e) });
    return;
  }
  // Still here: the close guard kept the window open, or the restart failed.
  window.setTimeout(() => put({ restarting: false }), 4000);
}
function useUpdateApproval(
  state: UpdateState | undefined,
  s: Snapshot,
  quiet: boolean,
  blocked: boolean,
  close: () => void,
) {
  const latest = useRef(s);
  useEffect(() => {
    latest.current = s;
  });
  const [wanted, want] = useState(false);
  const [error, warn] = useState("");
  const approved = useRef(false);
  const ready = !!state?.pending;
  const digest = state?.update?.digest;
  const visible = !!digest && (state?.policy !== "off" || ready);
  useEffect(() => {
    if (!visible) close();
    // Closing, changing versions or starting a set withdraws permission
    // to restart at the end of a download.
    return () => {
      approved.current = false;
    };
  }, [close, digest, visible, quiet, blocked, state?.policy]);
  async function update(duringSession: boolean) {
    if (!digest) return;
    warn("");
    want(true);
    approved.current = true;
    try {
      await acceptUpdate(digest, {
        transfer: task,
        duringSession,
        approved: () => (approved.current ? store.state : undefined),
        prepare: (digest) => run("prepare", { digest, duringSession }),
        restart: () => restart(digest, latest.current),
      });
    } catch (e) {
      warn(String(e));
    } finally {
      want(false);
    }
  }
  return { wanted, error, update };
}

const sameSession = (
  a: ReturnType<typeof localSession>,
  b: ReturnType<typeof localSession>,
) => JSON.stringify(a) === JSON.stringify(b);

/** Download if needed, then restart, without leaving the window. A set that
 * is playing or recording is ended only after a second press. */
function useRestartNow(s: Snapshot, streaming: boolean | undefined) {
  const latest = useRef({ s, streaming });
  useEffect(() => {
    latest.current = { s, streaming };
  });
  const [working, work] = useState(false);
  const [asked, ask] = useState<ReturnType<typeof localSession>>();
  const [error, warn] = useState("");
  async function go() {
    const digest = store.state?.update?.digest;
    if (!digest) return;
    warn("");
    const session = localSession(latest.current.s);
    if (session && !sameSession(session, asked)) return ask(session);
    ask(undefined);
    work(true);
    try {
      await task;
      // This press is enough, also while Updates is off.
      if (store.state?.update?.digest === digest && !store.state.pending)
        await run("prepare", { digest, duringSession: true });
      const { pending, update } = store.state ?? {};
      if (!pending || update?.digest !== digest) return;
      // A controller can start a deck or a take during the download.
      const now = localSession(latest.current.s);
      if (updateBlock(latest.current.s, latest.current.streaming)) return;
      if (now && !sameSession(now, session)) ask(now);
      else await restart(digest, latest.current.s, now);
    } catch (e) {
      warn(String(e));
    } finally {
      work(false);
    }
  }
  return { working, asked: !!asked, cancel: () => ask(undefined), error, go };
}

function sessionWarning(s: Snapshot) {
  const recording = s.recordings?.automatic ? "background" : "manual";
  return restartWarning(
    s.view.board.decks.some((d) => d.playing),
    s.record ? recording : undefined,
  );
}

function UpdateProgress({
  state,
  busy,
  restarting,
}: {
  state: UpdateState;
  busy: boolean;
  restarting: boolean;
}) {
  if (!busy && state.progress == null) return null;
  const ready = state.pending;
  return (
    <div className="updateProgress" role="status">
      <progress max={100} value={ready ? 100 : (state.progress ?? undefined)} />
      {state.progress == null && !ready
        ? "Checking update…"
        : updateButton(state, restarting)?.label}
    </div>
  );
}

// The confirmation can appear on open or replace download progress.
function focusCancel(el: HTMLButtonElement | null) {
  el?.setAttribute("autofocus", "");
  if (el?.closest("dialog[open]")) el.focus();
}

/** Opens by itself at launch, and from the title bar. */
export function UpdateOffer({
  s,
  quiet,
  close,
}: {
  s: Snapshot;
  quiet: boolean;
  close: () => void;
}) {
  const { state, restarting, failure } = useUpdates();
  const streaming = useBroadcastActive();
  const block = updateBlock(s, streaming);
  const { wanted, error, update } = useUpdateApproval(
    state,
    s,
    quiet,
    !!block,
    close,
  );
  if (!state?.update) return null;
  const { digest } = state.update;
  const ready = state.pending;
  const busy = wanted || restarting;
  const session = localSession(s);
  const confirm = ready && !!session && !block;
  const warning =
    block ||
    (session &&
      (ready
        ? sessionWarning(s)
        : "Your session can continue during the download. Selecta will ask before restarting."));
  const message = error || failure;
  return (
    <Pop
      title={
        "Selecta " +
        state.update.build.app +
        (ready || state.downloaded ? " is ready to install" : " is available")
      }
      close={close}
      dismissal={restarting ? "locked" : undefined}
    >
      <div className="updatePanel" data-id="update-offer">
        {state.update.notes && (
          <div className="updateDetail">
            <span>What’s new</span>
            <p>{state.update.notes}</p>
          </div>
        )}
        {!state.update.compatible && <OldRooms />}
        {warning && (
          <p role="status" className={confirm ? "updateSummary" : undefined}>
            {warning}
          </p>
        )}
        {message && (
          <p role="alert" className="amber">
            {message}
          </p>
        )}
        <UpdateProgress state={state} busy={busy} restarting={restarting} />
        <div className="updateActions">
          {!confirm && (
            <label className="check">
              <input
                type="checkbox"
                data-id="update-dont-ask"
                defaultChecked={!asksAtLaunch()}
                onChange={(e) => askAtLaunch(!e.target.checked)}
              />
              Don’t ask again
            </label>
          )}
          <button
            key={confirm ? "cancel" : "later"}
            ref={confirm ? focusCancel : undefined}
            className="bare"
            disabled={restarting}
            onClick={close}
          >
            {ready ? "On next launch" : "Not now"}
          </button>
          <button
            key={confirm ? "confirm" : "update"}
            className="primary"
            data-id="update-now"
            data-agent-secret={confirm || undefined}
            disabled={busy || !!block}
            onClick={() =>
              void (ready ? restart(digest, s, session) : update(!!session))
            }
          >
            {ready ? "Restart" : "Update"}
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
  now,
  block,
}: UpdateView & {
  busy: boolean;
  start: (op: string, fields?: object) => Promise<void>;
  now: ReturnType<typeof useRestartNow>;
  block: string;
}) {
  const { update, pending } = state;
  const restartButton = update && (
    <button
      className="primary"
      data-id="update-restart"
      // A press can join a download that is already running.
      disabled={now.working || !!block}
      onClick={() => void now.go()}
    >
      {pending ? "Restart" : "Update and restart"}
    </button>
  );
  if (now.asked)
    return (
      <div className="updateActions">
        <button ref={focusCancel} className="bare" onClick={now.cancel}>
          Cancel
        </button>
        {restartButton}
      </div>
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
  s,
  state,
  streaming,
  action,
  start,
  now,
  restarting,
}: UpdateView & {
  s: Snapshot;
  action: string;
  start: (op: string, fields?: object) => Promise<void>;
  now: ReturnType<typeof useRestartNow>;
  restarting: boolean;
}) {
  const locked = now.working || restarting;
  const busy = !!action || state.busy || locked;
  const block = state.update ? updateBlock(s, streaming) : "";
  return (
    <>
      {state.isolated && <small>Offline update test · Local files only</small>}
      <label>
        Updates
        <select
          data-id="update-policy"
          disabled={locked || (!!action && action !== "prepare")}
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
      <UpdateProgress state={state} busy={busy} restarting={restarting} />
      {now.asked ? (
        <p role="status" className="updateSummary">
          {sessionWarning(s)}
        </p>
      ) : (
        state.pending && block && <p role="status">{block}</p>
      )}
      <UpdateActions
        state={state}
        streaming={streaming}
        busy={busy}
        start={start}
        now={now}
        block={block}
      />
    </>
  );
}

export function AboutSelecta({
  s,
  close,
  notes,
  diagnostics,
  installed,
  dataFolder,
}: {
  s: Snapshot;
  close: () => void;
  notes: () => void;
  diagnostics: () => void;
  installed: boolean;
  dataFolder?: string;
}) {
  const desktop = "__TAURI_INTERNALS__" in window;
  const { state, restarting, failure } = useUpdates();
  const streaming = useBroadcastActive();
  const now = useRestartNow(s, streaming);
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
  const message = error || now.error || failure;
  return (
    <Pop
      title="About Selecta"
      close={close}
      closeId="about-close"
      dismissal={now.working || restarting ? "locked" : undefined}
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
              s={s}
              now={now}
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
