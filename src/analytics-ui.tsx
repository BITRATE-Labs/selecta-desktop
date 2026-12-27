import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { Snapshot } from "./api";
import type { UsageKey, UsageSettings } from "./analytics-core";
import copy from "./usage-copy.json" with { type: "json" };
import {
  activate,
  analyticsConfigured,
  choice,
  toggleUsage,
  desk,
  listen,
  onByDefault,
  reportingId,
  seen,
  subscribe,
  summary,
  usagePending,
} from "./analytics-runtime";
export { analyticsConfigured };

export function DeskAnalytics({
  snapshot,
  layout,
  settings,
}: {
  snapshot: Snapshot;
  layout: string;
  settings?: UsageSettings;
}) {
  useEffect(() => activate("desk", settings), [settings]);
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
  const detail = useId();
  useEffect(() => seen, []);
  if (!analyticsConfigured || !state.ready) return null;
  const value = choice();
  const sharing = value.enabled || state.unseen;
  const toggle = (option: UsageKey, checked: boolean) =>
    warn(!toggleUsage(option, checked));
  const form = (
    <div className="selectaAnalytics">
      <label className="check">
        <input
          type="checkbox"
          checked={sharing}
          onChange={(e) => toggle("usage.selecta", e.target.checked)}
        />{" "}
        Share usage with Selecta
      </label>
      <p>{onByDefault ? copy.windows : copy.web}</p>
      {sharing && state.desk && (
        <div data-agent-secret>
          <label className="check">
            <input
              type="checkbox"
              data-id="usage-settings"
              checked={value.settings}
              aria-describedby={detail}
              onChange={(e) => toggle("usage.settings", e.target.checked)}
            />{" "}
            {copy.settings}
          </label>
          <p id={detail}>{copy.detail}</p>
        </div>
      )}
      {value.enabled && !onByDefault && (
        <label className="check">
          <input
            type="checkbox"
            checked={value.named}
            onChange={(e) => toggle("usage.named", e.target.checked)}
          />{" "}
          Include my DJ name{state.name ? " (" + state.name + ")" : " when set"}
        </label>
      )}
      {value.enabled && (
        <details>
          <summary>Reporting ID</summary>
          <code style={{ userSelect: "all", overflowWrap: "anywhere" }}>
            {reportingId()}
          </code>
          <p>Needed to request deletion. Turning sharing off erases it.</p>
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
export const useUsageUnseen = () =>
  useSyncExternalStore(subscribe, summary).unseen;
export const useUsagePending = () =>
  useSyncExternalStore(subscribe, usagePending);
