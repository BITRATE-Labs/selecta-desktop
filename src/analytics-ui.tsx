import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { Snapshot } from "./api";
import type { UsageKey, UsageSettings } from "./analytics-core";
import copy from "./usage-copy.json" with { type: "json" };
import {
  activate,
  analyticsConfigured,
  choice,
  configure,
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
          aria-describedby={detail}
          checked={sharing}
          onChange={(e) => toggle("usage.selecta", e.target.checked)}
        />{" "}
        Share usage with Selecta
      </label>
      <p id={detail}>
        {onByDefault ? copy.windows : copy.web}
        {state.desk &&
          " Includes the names of settings you change. Their values stay here."}
      </p>
      {state.desk && value.enabled && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={!!value.cues}
              onChange={(e) =>
                warn(!configure({ ...value, cues: e.target.checked }))
              }
            />{" "}
            Share timing corrections
          </label>
          <p>
            Compare Selecta and Rekordbox timing with the grids, cues and
            phrases you save. Excludes private tracks, audio and track names.
          </p>
        </>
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
