import { memo } from "react";
import { LabMark } from "./labs";
import {
  historyFilter,
  keyModes,
  keyMode,
  type KeyMode,
  historyFilters,
  requiresDeck,
  type HistoryFilter,
  type Scope,
} from "./discovery";
import "./discovery.css";

// The catalog can contain hundreds of playlists. Keep their option nodes
// stable while the deck and track selection change.
const ScopeOptions = memo(function ScopeOptions({
  scopes,
}: {
  scopes: Scope[];
}) {
  return (["Playlists", "Playlist folders", "Music folders"] as const).map(
    (group) => {
      const options = scopes.filter((s) => s.group === group);
      return options.length ? (
        <optgroup label={group} key={group}>
          {options.map((s) => (
            <option value={s.key} key={s.key}>
              {s.name}
            </option>
          ))}
        </optgroup>
      ) : null;
    },
  );
});

export function DiscoveryBar({
  showModes,
  mode,
  setMode,
  filter,
  hasDeck,
  setFilter,
  discover,
  scopeKey,
  scopes,
  change,
}: {
  showModes: boolean;
  mode: KeyMode;
  setMode: (mode: KeyMode) => void;
  filter: HistoryFilter;
  hasDeck: boolean;
  setFilter: (value: HistoryFilter) => void;
  discover: boolean;
  scopeKey: string;
  scopes: Scope[];
  change: (discover: boolean, scopeKey: string) => void;
}) {
  return (
    <div className="discoveryBar" role="group" aria-label="Recommendations">
      {showModes && (
        <>
          <button
            aria-pressed={!discover}
            onClick={() => change(false, scopeKey)}
          >
            Recommended
          </button>
          <button
            aria-pressed={discover}
            onClick={() => change(true, scopeKey)}
          >
            <LabMark feature="discover" /> Discover
          </button>
          <select
            aria-label="Recommendation source"
            value={scopeKey}
            onChange={(e) => change(discover, e.target.value)}
          >
            <option value="">All tracks</option>
            {scopeKey && !scopes.some((s) => s.key === scopeKey) && (
              <option value={scopeKey} disabled>
                Unavailable
              </option>
            )}
            <ScopeOptions scopes={scopes} />
          </select>
        </>
      )}
      <select
        aria-label="Key preference"
        className={mode === "normal" ? "" : "historyActive"}
        value={mode}
        onChange={(e) => setMode(keyMode(e.target.value))}
      >
        {Object.entries(keyModes).map(([id, label]) => (
          <option key={id} value={id}>
            {id === "normal" ? "Key as tagged" : label}
          </option>
        ))}
      </select>
      <select
        aria-label="Performance history"
        className={filter === "all" ? "" : "historyActive"}
        value={filter}
        onChange={(e) => setFilter(historyFilter(e.target.value))}
      >
        {Object.entries(historyFilters).map(([key, label]) => (
          <option
            key={key}
            value={key}
            disabled={!hasDeck && requiresDeck(historyFilter(key))}
          >
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}
