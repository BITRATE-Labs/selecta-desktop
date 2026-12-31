import { useEffect, useState } from "react";
import { send } from "./api";
import { savedName } from "./name-step";
import { publicCode } from "./room-link";
import { djName } from "./shell-rules";
import { browserStage } from "./stage-live-adapter";
import { useRoomLayers } from "./visual-room-layers";
import { legacyStream, sceneLayers } from "./visual-scenes";
import type { Inventory, Program, Venue, VisualScene } from "./visual-show";
import { useListenerLink } from "./visual-stream";

type Shows = Record<Venue, { draft: VisualScene; program?: Program }>;

export function useVisualRoom(
  shows: Shows,
  venue: Venue,
  room: string | undefined,
  loaded: boolean,
  pending: boolean,
  warn: (message: string) => void,
) {
  const legacy = useListenerLink(
    room,
    !loaded || legacyStream(shows.simple.draft),
    !loaded || legacyStream(shows.simple.program?.layout),
    warn,
  );
  const ready = loaded && !pending;
  const layers = {
    simple: useRoomLayers("simple", room, shows.simple.program, ready, warn),
    orbit: useRoomLayers("orbit", room, shows.orbit.program, ready, warn),
  };
  const { draft } = shows[venue];
  const needsRoomTake = layers[venue].needsTake;
  const listener = {
    ...legacy,
    code: venue === "simple" ? legacy.code : undefined,
    pending: (venue === "simple" && legacy.pending) || needsRoomTake(draft),
    layerCode: sceneLayers(draft).present.has("room-code")
      ? (room && publicCode(room)) || "••••••"
      : undefined,
  };
  function commitRoom(to: Venue, layout: VisualScene, revision: number) {
    if (to === "simple") legacy.commit();
    return layers[to].commit(layout, revision);
  }
  return { listener, needsRoomTake, commitRoom };
}

function showsCredits(program?: Program) {
  return !!program?.layout && sceneLayers(program.layout).soloCredit;
}

/** The waveform lanes on the picture follow the decks the DJ has in view. */
export function useStageLanes(count: number) {
  useEffect(() => {
    if (browserStage) browserStage.lanes = count;
    else void send("visuals", { action: "lanes", count }).catch(() => {});
  }, [count]);
}

// A restored Program can start from the broadcast controls before Visuals opens.
export function useSoloCredit(
  loaded: boolean,
  base: string,
  preview: VisualScene | undefined,
  shows: Shows,
) {
  const [restored, setRestored] = useState("");
  useEffect(() => {
    if (loaded || !base) return;
    let current = true;
    void send<Inventory>("visuals", { action: "list" })
      .then(({ shows }) => {
        if (current && Object.values(shows).some(showsCredits))
          setRestored(base);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [loaded, base]);

  // A credit belongs to this DJ, never to a saved or exported scene.
  const requested =
    (preview && sceneLayers(preview).soloCredit) ||
    showsCredits(shows.simple.program) ||
    showsCredits(shows.orbit.program);
  const enabled = !!base && (loaded ? requested : restored === base);
  useEffect(() => {
    if (!enabled) return;
    const credit = (name: string) => {
      if (browserStage) browserStage.soloDj = name;
      else void send("visuals", { action: "solo_dj", name }).catch(() => {});
    };
    const refresh = () => credit(djName(savedName()));
    refresh();
    window.addEventListener("selecta-profile", refresh);
    return () => {
      window.removeEventListener("selecta-profile", refresh);
      credit("");
    };
  }, [enabled]);
}
