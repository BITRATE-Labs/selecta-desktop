import { useContext, useMemo, type ContextType } from "react";
import { scopedSongs, type HistoryFilter, type KeyMode } from "./discovery";
import { follow, isEmpty, useHeld } from "./held-ranking";
import type { libraryIndex } from "./library-parts";
import { MixContext, PlayedContext } from "./mix-context";
import { recommend } from "./mix-marks";
import { displayKey } from "./music";
import type { RecommendationPin } from "./recommendation-target";
import type { recordingHistory } from "./set-history";
import type { useHidden } from "./use-hidden";

type Mix = ContextType<typeof MixContext>;

/** Recommendations for the master or a pinned deck. */
export function useDeckMatches({
  showing,
  checking,
  catalog,
  hidden,
  groups,
  recorded,
  ids,
  target,
  discover,
  filter,
  keyMode,
  scope,
}: {
  showing: boolean;
  checking: boolean;
  catalog: ReturnType<typeof libraryIndex>;
  hidden: ReturnType<typeof useHidden>;
  groups: Mix["groups"];
  recorded: ReturnType<typeof recordingHistory>;
  /** On the decks. */
  ids: string[];
  target: RecommendationPin | Mix["reference"];
  discover: boolean;
  filter: HistoryFilter;
  keyMode?: KeyMode;
  /** Null when the chosen source is gone. */
  scope?: Parameters<typeof scopedSongs>[1] | null;
}) {
  const played = useContext(PlayedContext);
  const pool = useMemo(
    () =>
      showing && scope !== null
        ? hidden.visible(scopedSongs(catalog, scope))
        : [],
    [showing, scope, hidden, catalog],
  );
  const asked = useMemo(() => {
    if (!showing) return;
    const rank = () =>
      recommend(
        pool,
        target.anchors.map(catalog.recordingId),
        target.key,
        target.tempo,
        target.artist,
        groups,
        (t) => displayKey(t.key),
        target.delays,
        undefined,
        played,
        target.genre,
        recorded.pairs,
        {
          discover,
          referenceSong: catalog.items.get(target.anchors[0]),
          styles: target.styles,
          keyMode,
          history: recorded,
          filter,
          drops: target.drops?.map((d) => ({
            ...d,
            id: catalog.recordingId(d.id),
          })),
          // Discover interleaves new and familiar tracks, so it must exclude
          // loaded decks before ordering. Others return to their place when
          // the deck lets them go.
          exclude: discover ? ids.map(catalog.recordingId) : undefined,
          energy: target.energy,
          hidden: hidden.hasId,
        },
      );
    // At launch the sources open one after the other, so checking counts.
    const source = scope && scope.key;
    return {
      question: [target, source, discover, filter, keyMode, checking],
      rank,
    };
  }, [
    showing,
    checking,
    catalog,
    hidden,
    groups,
    recorded,
    ids,
    target,
    discover,
    filter,
    keyMode,
    scope,
    pool,
    played,
  ]);
  const [held, askAgain] = useHeld(asked);
  const ranking = useMemo(() => held?.rank(), [held]);
  const matches = useMemo(() => {
    if (!ranking) return;
    const loaded = new Set(ids.map(catalog.recordingId));
    return follow(
      ranking,
      pool,
      catalog.recordingId,
      (s) => loaded.has(s.recordingId ?? s.id) || played.has(s.id),
    );
  }, [ranking, ids, catalog, pool, played]);
  if (matches && isEmpty(matches)) askAgain();
  return matches;
}
