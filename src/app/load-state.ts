import {
  changeChoices,
  targets,
  useChoices,
  setMapped,
} from "../control-choices";
import { usePhysicalState } from "../physical";
import { MixHistory } from "../smart-load";
import { useAutoMix } from "../use-auto-mix";
import { useAnalysis } from "../use-phrases";
import { useDropAlign } from "../use-drop-align";
import { useState, useCallback, useMemo, useLayoutEffect } from "react";
import { type Song, type Side, type Snapshot, type Library } from "../api";
import { canLoad } from "../panels";
import { SessionPlays, withAliases } from "../session-plays";

import type { RefObject } from "react";
import type { useLoads } from "./loads";

export function useLoadChoices(
  s: Snapshot | undefined,
  analyzed: ReturnType<typeof useAnalysis>,
  autoMix: ReturnType<typeof useAutoMix>,
) {
  const {
    live: liveLoad,
    assisted,
    mute: muteLoad,
    firstAtZero,
  } = useChoices();
  const prepareLoad = liveLoad || assisted || firstAtZero;
  const physical = usePhysicalState(s?.midi_positions, targets(s));
  useLayoutEffect(() => setMapped(s), [s]);
  const dropped = useDropAlign(s, analyzed, autoMix.on || !prepareLoad);
  function changeLive(value: boolean) {
    dropped.current.clear();
    changeChoices({ live: value });
  }
  return {
    liveLoad,
    muteLoad,
    prepareLoad,
    physical,
    dropped,
    changeLive,
    previewLive: liveLoad && !autoMix.on,
  };
}

export function useHistory(lib: Library) {
  const [mixHistory] = useState(() => new MixHistory());
  const [sessionPlays] = useState(() => new SessionPlays());
  const [played, setPlayed] = useState(sessionPlays.ids);
  const playedRows = useMemo(
    () => withAliases(played, lib.catalog?.native_ids),
    [played, lib.catalog?.native_ids],
  );
  return { mixHistory, sessionPlays, played, setPlayed, playedRows };
}

export function useExample(
  latest: RefObject<Snapshot | undefined>,
  byId: Map<string, Song>,
  lib: Library,
  put: ReturnType<typeof useLoads>["put"],
) {
  const loadExample = useCallback(() => {
    const state = latest.current;
    if (!state || state.review) return;
    for (const i of [0, 1] as Side[])
      if (canLoad((state.plan || state.view.board).decks[i], state))
        put(i, byId.get(lib.demos[i]), "paused");
  }, [lib.demos, byId, put, latest]);
  return loadExample;
}
