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
import { useState, useRef, useCallback, useMemo, useLayoutEffect } from "react";
import { type Song, type Side, type Snapshot, type Library } from "../api";
import { canLoad } from "../panels";
import { SessionPlays, withAliases } from "../session-plays";
import { libraryIndex } from "../library-parts";

import type { RefObject } from "react";
import type { useLoads } from "./loads";

function useFaderFeedback(s?: Snapshot) {
  const previous = useRef<Snapshot["view"]["board"]["decks"] | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    const old = previous.current;
    const decks = s && !s.review ? s.view.board.decks : undefined;
    previous.current = decks;
    if (!old || !decks) return;
    decks.forEach((d, side) => {
      const prior = old[side];
      if (!prior) return;
      // Animate the actual aligned start. A rejected request, a fader
      // already down, or lowering a running channel never draws sparks.
      if (
        prior.id === d.id &&
        prior.rev === d.rev &&
        !prior.playing &&
        d.playing &&
        d.starts > prior.starts &&
        prior.fader > 0 &&
        d.fader === 0
      )
        window.dispatchEvent(
          new CustomEvent("selecta-fader-lift", {
            detail: { side, downFrom: prior.fader },
          }),
        );
      if (
        d.owner === s?.room?.role &&
        d.solo_fader === "raised" &&
        d.fader === 1 &&
        (old[side].rev !== d.rev || old[side].solo_fader !== "raised")
      )
        window.dispatchEvent(
          new CustomEvent("selecta-fader-lift", { detail: { side } }),
        );
    });
  }, [s]);
}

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
  useFaderFeedback(s);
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
    () =>
      played.size
        ? withAliases(
            played,
            lib.catalog?.native_ids,
            libraryIndex(lib).copyGroups,
          )
        : played,
    [played, lib],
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
