import { useState, useEffect } from "react";
import { type BuildInfo, onSettingsChanged, send } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import "./updates.css";

export const modes = {
  auto: [
    "Automatic",
    "Prepare compatible updates between sets. They take effect next time you open the app.",
  ],
  notify: [
    "Notify me",
    "Check when the app opens. You choose when to download.",
  ],
  off: [
    "Off",
    "Check only when you ask. Turning updates off also cancels a pending update.",
  ],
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
  pending: boolean;
  checked: boolean;
  busy: boolean;
};
function version({ network: n }: BuildInfo) {
  return n.major + "." + n.minor;
}
function request(action: string, fields?: object) {
  return send<UpdateState>("updates", { action, ...fields });
}
export const updateStatus = () => request("status");
let publish: (s: UpdateState) => void = () => {};
// Check 9 s after the library is available, then on focus at most every
// 30 minutes. Native code checks the room, live playback and recording again
// before fetching even the release notice. The title bar shows the result.
export function useUpdateCheck(ready: boolean) {
  const [state, load] = useState<UpdateState>();
  useEffect(() => {
    publish = load;
    void request("status").then(load, () => {});
    if (!ready) return;
    let next = Date.now() + 9000;
    const check = () => {
      if (document.hidden || Date.now() < next) return;
      next = Date.now() + 30 * 60e3;
      // An offline start is normal. Stay quiet.
      void request("startup").then(load, () => {});
    };
    const timer = window.setTimeout(check, 9000);
    window.addEventListener("focus", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
    };
  }, [ready]);
  return state;
}
export function Updates({
  close,
  installed,
}: {
  close: () => void;
  installed: boolean;
}) {
  const [state, load] = useState<UpdateState>();
  useEffect(() => {
    if (state) publish(state);
  }, [state]);
  const [action, working] = useState("");
  const [error, warn] = useState("");
  useEffect(() => {
    let active = true;
    let timer = 0;
    function read() {
      request("status")
        .then((s) => {
          if (!active) return;
          load(s);
          if (s.busy) timer = window.setTimeout(read, 480);
        })
        .catch((e) => {
          if (active) warn(String(e));
        });
    }
    read();
    // An agent may change the policy while this is open.
    const stop = onSettingsChanged(read);
    return () => {
      active = false;
      window.clearTimeout(timer);
      stop();
    };
  }, []);
  async function run(op: string, fields?: object) {
    warn("");
    working(op);
    try {
      load(await request(op, fields));
    } catch (e) {
      warn(String(e));
      load(await request("status").catch(() => undefined));
    } finally {
      working("");
    }
  }
  const update = state?.update;
  const busy = !!action || !!state?.busy;
  return (
    <Pop title="Version and updates" close={close}>
      <section className="updatePanel">
        {state && (
          <>
            <div className="updateBuilds" data-id="update-build">
              <div>
                <span>Selecta</span>
                <strong>{state.current.app}</strong>
              </div>
              <div>
                <span>Room protocol</span>
                <strong>{version(state.current)}</strong>
              </div>
            </div>
            <p>
              Friends can use different app versions. This build supports rooms
              from {state.current.network.major}.
              {state.current.network.min_minor} through {version(state.current)}
              , plus newer rooms that still support this range.
            </p>
            {state.configured ? (
              <>
                {state.isolated && (
                  <small>Offline update test · Local files only</small>
                )}
                <label>
                  Updates
                  <select
                    data-id="update-policy"
                    disabled={!!action && action !== "prepare"}
                    value={state.policy}
                    onChange={(e) =>
                      void run("policy", { policy: e.currentTarget.value })
                    }
                  >
                    {(Object.keys(modes) as Mode[]).map((m) => (
                      <option key={m} value={m}>
                        {modes[m][0]}
                      </option>
                    ))}
                  </select>
                </label>
                <p>{modes[state.policy][1]}</p>
                {update ? (
                  <div
                    className="updateDetail"
                    data-id={
                      state.pending ? "update-ready" : "update-candidate"
                    }
                  >
                    <div className="updateHeadline">
                      <Icon
                        name={state.pending ? "check" : "update"}
                        size={19}
                      />
                      <strong>
                        {state.pending
                          ? "Ready for next launch"
                          : "Version " + update.build.app + " available"}
                      </strong>
                    </div>
                    <span>
                      Selecta {update.build.app} · Room {version(update.build)}{" "}
                      · {(update.bytes / 1e6).toFixed(1)} MB
                    </span>
                    {update.notes && <p>{update.notes}</p>}
                    {!update.compatible && (
                      <p className="amber">
                        Room compatibility changes. Coordinate with your friends
                        before updating. This version needs your approval.
                      </p>
                    )}
                  </div>
                ) : (
                  state.checked && (
                    <div className="updateHeadline" data-id="update-current">
                      <Icon name="check" />
                      You’re up to date
                    </div>
                  )
                )}
                <div className="updateActions" aria-live="polite">
                  {busy && (
                    <span>
                      {action === "prepare" ? "Preparing update…" : "Checking…"}
                    </span>
                  )}
                  {state.pending ? (
                    <button
                      data-id="update-cancel"
                      disabled={busy}
                      onClick={() => void run("cancel")}
                    >
                      Cancel update
                    </button>
                  ) : (
                    <>
                      <button
                        data-id="update-check"
                        disabled={busy}
                        onClick={() => void run("check")}
                      >
                        Check now
                      </button>
                      {update && (
                        <button
                          className="primary"
                          data-id="update-prepare"
                          disabled={busy}
                          onClick={() =>
                            void run("prepare", { digest: update.digest })
                          }
                        >
                          Update on next launch
                        </button>
                      )}
                    </>
                  )}
                </div>
              </>
            ) : (
              <div className="updateDetail" data-id="update-offline">
                <div className="updateHeadline">
                  <Icon name="shield" />
                  <strong>Manual updates only</strong>
                </div>
                <p>
                  {installed
                    ? "Close Selecta and run the newer installer. Your settings, library and recordings stay on this computer."
                    : "This portable copy keeps your settings, library and recordings in the Data folder beside the app. Keep that folder when you update."}
                </p>
              </div>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="amber">
            {error}
          </p>
        )}
      </section>
    </Pop>
  );
}
