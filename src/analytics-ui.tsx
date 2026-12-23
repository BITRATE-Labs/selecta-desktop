import { useEffect, useState, useSyncExternalStore } from "react";
import type { Snapshot } from "./api";
import {
  activate,
  analyticsConfigured,
  choice,
  configure,
  desk,
  listen,
  reportingId,
  subscribe,
  summary,
} from "./analytics-runtime";
export { analyticsConfigured };

export function DeskAnalytics({
  snapshot,
  layout,
}: {
  snapshot: Snapshot;
  layout: string;
}) {
  useEffect(() => activate("desk"), []);
  useEffect(() => desk(snapshot, layout), [snapshot, layout]);
  return null;
}
type Status = {
  kind: string;
  peak?: number;
  view?: { phase: string };
  stop?: string;
};
export function RadioAnalytics({
  status,
  audible,
}: {
  status: Status | null;
  audible: boolean;
}) {
  useEffect(() => () => listen(null, false), []);
  useEffect(() => listen(status, audible), [status, audible]);
  return null;
}
export function AnalyticsPreferences({
  expanded = false,
}: {
  expanded?: boolean;
}) {
  const state = useSyncExternalStore(subscribe, summary);
  const [failed, warn] = useState(false);
  if (!analyticsConfigured || !state.ready) return null;
  const toggle = (enabled: boolean, named: boolean) =>
    warn(!configure({ enabled, named }));
  const value = choice();
  const form = (
    <div className="selectaAnalytics">
      <label className="check">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => toggle(e.target.checked, false)}
        />{" "}
        Share usage with Selecta
      </label>
      <p>
        PostHog measures return visits, playback, room joins, clicks by area and
        audio or room problems. Signed-in activity links across devices. PostHog
        sees your network address. Audio and track titles stay private.
      </p>
      {value.enabled && (
        <label className="check">
          <input
            type="checkbox"
            checked={value.named}
            onChange={(e) => toggle(true, e.target.checked)}
          />{" "}
          Include my DJ name{state.name ? " (" + state.name + ")" : " when set"}
        </label>
      )}
      <small>
        Changes apply immediately on this device. Turning sharing off stops
        future reports.
      </small>
      {value.enabled && (
        <details>
          <summary>Reporting ID</summary>
          <code style={{ userSelect: "all", overflowWrap: "anywhere" }}>
            {reportingId()}
          </code>
          <p>
            Save this ID before turning sharing off if you plan to request
            deletion.
          </p>
        </details>
      )}
      {failed && (
        <p role="alert">Couldn’t save this preference. Sharing is off here.</p>
      )}
    </div>
  );
  return expanded ? (
    form
  ) : (
    <details>
      <summary>Usage privacy</summary>
      {form}
    </details>
  );
}
