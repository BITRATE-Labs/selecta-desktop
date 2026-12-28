import type { PaneView } from "./library-pane-model";
import type { PlaylistChoice } from "./playlist-target";
import { Icon } from "./icons";
import { RecommendationSource } from "./recommendation-source";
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
          <div
            className="joined recommendationModes"
            role="group"
            aria-label="Ranking"
          >
            <button
              type="button"
              aria-label="Recommended"
              data-hint="Recommended"
              aria-pressed={!discover}
              onClick={() => change(false, scopeKey)}
            >
              <Icon name="smartSnap" size={15} />
              <span className="modeName">Recommended</span>
            </button>
            <button
              type="button"
              aria-label="Discover"
              data-hint="Discover"
              aria-pressed={discover}
              onClick={() => change(true, scopeKey)}
            >
              <LabMark feature="discover" />
              <span className="modeName">Discover</span>
            </button>
          </div>
          <RecommendationSource
            scopeKey={scopeKey}
            scopes={scopes}
            choose={(key) => change(discover, key)}
          />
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
