import type { PaneView } from "./library-pane-model";
import type { PlaylistChoice } from "./playlist-target";
import { memo } from "react";
import {
  RecommendationTarget,
  type RecommendationPin,
} from "./recommendation-target";
import { LabMark } from "./labs";
import {
  historyFilter,
  keyModes,
  keyMode,
  historyFilters,
  requiresDeck,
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
  reason,
  pinned,
  playlist,
  choose,
  discover,
  scopeKey,
  scopes,
  change,
}: {
  showModes: boolean;
  reason?: string;
  pinned?: RecommendationPin;
  playlist: PlaylistChoice;
  choose: (value?: RecommendationPin) => void;
  discover: boolean;
  scopeKey: string;
  scopes: Scope[];
  change: (discover: boolean, scopeKey: string) => void;
}) {
  return (
    <div className="discoveryBar" role="group" aria-label="Recommendations">
      <RecommendationTarget
        pinned={pinned}
        choose={choose}
        playlist={playlist}
      />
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
      {reason && !showModes && !playlist.active && (
        <span
          className="recommendationReason"
          data-agent-secret
          data-hint={reason}
        >
          {reason}
        </span>
      )}
    </div>
  );
}

const resetOrder = {
  sort: { by: "order" as const, desc: false },
  selected: "",
  occurrence: undefined,
};

export function RecommendationFilters({ view }: { view: PaneView }) {
  const { update, p } = view.settings;
  const { setFilter: active, target, suggestions } = view.tracks;
  const hasTrack = suggestions
    ? suggestions.seedCount > 0
    : !!target.anchors.length;
  return (
    <div className="rankingFilters">
      <fieldset>
        <legend>Key preference</legend>
        <div>
          {Object.entries(keyModes).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={id === (p.rankingMode ?? "normal")}
              onClick={() =>
                update({ ...resetOrder, rankingMode: keyMode(id) })
              }
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Set history</legend>
        <div>
          {Object.entries(historyFilters).map(([id, label]) => {
            if (id === "all") return null;
            const value = historyFilter(id);
            return (
              <button
                type="button"
                key={id}
                aria-pressed={active === value}
                data-id={"history-" + id}
                disabled={active !== value && !hasTrack && requiresDeck(value)}
                onClick={() =>
                  update({
                    ...resetOrder,
                    setFilter: active === value ? "all" : value,
                  })
                }
              >
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
