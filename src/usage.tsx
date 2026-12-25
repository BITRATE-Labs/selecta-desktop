import { useEffect, useRef, useState } from "react";
import { send, complain, onSettingsChanged } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { AnalyticsPreferences } from "./analytics-ui";
type Region = "us" | "eu";
const labels = {
  ready: "Sharing is on",
  sent: "Last request accepted",
  offline: "Last request failed. Events are discarded when offline.",
  isolated: "Test profile · Network disabled",
  off: "Sharing is off",
};
export type Preferences = {
  enabled: boolean;
  configured: boolean;
  region: Region;
  status: keyof typeof labels;
};

export function Usage({ close }: { close: () => void }) {
  if ("selectaUnavailable" in globalThis)
    return (
      <Pop title="Usage analytics" close={close}>
        <AnalyticsPreferences expanded />
      </Pop>
    );
  return <DesktopUsage close={close} />;
}

function DesktopUsage({ close }: { close: () => void }) {
  const [base, load] = useState<Preferences>(),
    [enabled, share] = useState(false),
    [region, locate] = useState<Region>("us"),
    [key, edit] = useState<string>(),
    [busy, working] = useState(false),
    [error, warn] = useState(""),
    last = useRef<Preferences>(undefined);
  useEffect(() => {
    let mounted = true;
    const read = () =>
      void send<Preferences>("usage_settings")
        .then((value) => {
          if (!mounted) return;
          // Keep the DJ's unsaved edits: move only fields still as read.
          const old = last.current;
          last.current = value;
          load(value);
          locate((r) => (!old || r === old.region ? value.region : r));
          share((e) => (!old || e === old.enabled ? value.enabled : e));
        })
        .catch((e) => warn(String(e)));
    read();
    // An agent may change consent while this is open.
    const stop = onSettingsChanged(read);
    return () => {
      mounted = false;
      stop();
    };
  }, []);
  const configured = key === undefined ? base?.configured : !!key.trim();
  async function save() {
    working(true);
    warn("");
    try {
      await send("usage_set", {
        choice: { region, enabled, project_token: key },
      });
      close();
      complain(enabled ? "Usage sharing on" : "Usage sharing off");
    } catch (e) {
      warn(String(e));
      working(false);
    }
  }
  return (
    <Pop title="Usage analytics" close={close}>
      <div className="usage">
        <AnalyticsPreferences expanded />
        {base && (
          <>
            <label className="check">
              <input
                data-id="usage-opt"
                type="checkbox"
                checked={enabled}
                onChange={(e) => share(e.target.checked)}
              />
              <strong>Send to my own PostHog project</strong>
            </label>
            <p>
              This is optional. You can mix, record and join rooms with sharing
              off.
            </p>
            <div className="usageInfo">
              <Icon name="shield" size={21} />
              <div>
                <b>What gets sent</b>
                <p>
                  When you opt in, open the app, create or join a room, take
                  over the clock, save a recording or a diagnostics report, or
                  open a replay, we send the event name, app version and a
                  random ID that changes each launch.
                </p>
                <p>
                  Your audio, library, invites, DJ names and control movements
                  stay out of this project. The service can see your network
                  address when you connect.
                </p>
              </div>
            </div>
            <details className="usageProject" data-agent-secret>
              <summary data-id="usage-project">
                <Icon name="signal" size={16} />
                {base.configured
                  ? "PostHog · " + base.region.toUpperCase()
                  : "Set up a PostHog project"}
                <small>{labels[base.status]}</small>
              </summary>
              <div className="row">
                <label>
                  PostHog Cloud
                  <select
                    data-id="usage-region"
                    value={region}
                    onChange={(e) => locate(e.target.value as Region)}
                  >
                    <option value="us">US</option>
                    <option value="eu">EU</option>
                  </select>
                </label>
                <label>
                  Project token
                  <input
                    data-id="usage-token"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={150}
                    placeholder={
                      base.configured && key === undefined
                        ? "Project set · enter a token to replace"
                        : "phc_…"
                    }
                    value={key ?? ""}
                    onChange={(e) => edit(e.target.value)}
                  />
                </label>
              </div>
              <small>
                Use the public project token only. Never enter a personal API
                key.
              </small>
              {base.configured && key !== "" && (
                <button
                  data-id="usage-clear"
                  className="bare roomDanger"
                  onClick={() => {
                    share(false);
                    edit("");
                  }}
                >
                  Forget project
                </button>
              )}
            </details>
            {enabled && !configured && (
              <p className="amber">
                Add a project token above to enable sharing.
              </p>
            )}
          </>
        )}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        <div className="roomButtons">
          <button onClick={close}>Cancel</button>
          <button
            data-id="usage-save"
            className="primary"
            disabled={!base || busy || (enabled && !configured)}
            onClick={save}
          >
            Save
          </button>
        </div>
      </div>
    </Pop>
  );
}
