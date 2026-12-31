import type { SnapGesture } from "../snap-action";
import { useLayoutEffect } from "react";
import {
  type Song,
  type Side,
  type Snapshot,
  act,
  issue,
  letter,
} from "../api";
import { useLayout, type Pane } from "../layout";
import { type BrowserApi } from "../library";
import { mayEditMixer } from "../room-control";
import { asDj } from "../public-rooms";
import { changeScale } from "../visible-audio";

import type { RefObject } from "react";
import type { Panel } from "./panels";

type DeskView = Pick<
  ReturnType<typeof useLayout>,
  "layout" | "patch" | "expandLibrary"
>;
type Navigation = NonNullable<Snapshot["navigation"]>[number];

function browse(
  { op, value }: Navigation,
  api: BrowserApi | null,
  patch: DeskView["patch"],
) {
  if (!api) patch({ library: true }, true);
  else if (op === "browse") api.encoder(value);
  else if (op === "backview" || op === "browsepush") api.folders();
  else if (op === "browsepress") api.press();
  else api.stepPane(op === "nextpane" ? 1 : -1);
}

function changeView(
  { op, value }: Navigation,
  { layout, patch, expandLibrary }: DeskView,
  zoom: number,
  maximumZoom: number,
) {
  switch (op) {
    case "view":
      patch({ library: !layout.library });
      break;
    case "fullview":
      // Once more brings the DJ's own sizes back.
      if (!layout.locked) expandLibrary((on) => !on || !layout.library);
      patch({ library: true }, true);
      break;
    case "guidance":
      patch({ guidance: !layout.guidance });
      break;
    case "zoom":
      // Shift + browse: one detent is one Zoom button press, clockwise in.
      for (let i = 0; i < Math.abs(value); i++)
        zoom = changeScale(zoom, value < 0, maximumZoom);
      patch({ zoom });
      break;
  }
  return zoom;
}

function pressDeck(
  side: Side,
  api: BrowserApi | null,
  actions: Actions,
  state: Snapshot,
  patch: DeskView["patch"],
) {
  const track = api?.press(side);
  if (track) actions.load(side, track, state);
  else if (!api) patch({ library: true }, true);
}

function requestControl(
  state: Snapshot,
  byId: Map<string, Song>,
  latest: RefObject<Snapshot | undefined>,
) {
  const { press, room } = state;
  if (press && !document.querySelector("dialog[open]")) {
    const { op, side, id } = press;
    asDj(
      (op === "select"
        ? byId.get(id)?.title
        : room?.group?.decks[side]?.title) ?? "Deck " + letter(side),
      op === "select" || op === "copy_deck"
        ? "load"
        : op === "play" || op === "sample"
          ? "play"
          : undefined,
      () => {
        // Nobody holds these any more once the room answers.
        if (["cue_on", "pad_fx", "keyboard"].includes(op)) return;
        const now = latest.current!;
        // The room plays samples only for a DJ with a deck.
        if (op === "sample" && !mayEditMixer(now))
          void act(side, (now.plan ?? now.view.board).decks[side], "claim");
        void issue("control", { change: press });
      },
    );
  }
}

type Actions = {
  load: (
    side: Side,
    track: NonNullable<ReturnType<BrowserApi["press"]>>,
    state: Snapshot,
  ) => void;
  navigateLoad: (command: Navigation, state: Snapshot) => boolean;
  bass: () => void;
  snap: RefObject<SnapGesture | undefined>;
};

function controllerSnap(
  { track, side }: Navigation,
  state: Snapshot,
  actions: Actions,
) {
  if (track && state.deck_settings.snap_cue)
    actions.snap.current?.(state, side, track);
}

function canNavigate(state: Snapshot, blocked: boolean) {
  return (
    !state.review &&
    !blocked &&
    !document.querySelector("dialog[open],.menuList,.tempoMenu")
  );
}

// While browsing the cloud there is no visible local selection to load.
function visibleCommand(modal: Panel, op: Navigation["op"]) {
  return modal !== "selecta" || op === "smart_snap" || op === "swap";
}

export function useController(
  navigate: RefObject<(state: Snapshot) => void>,
  { modal, menu, customize }: { modal: Panel; menu: boolean; customize?: Pane },
  view: DeskView,
  maximumZoom: number,
  browser: RefObject<BrowserApi | null>,
  byId: Map<string, Song>,
  latest: RefObject<Snapshot | undefined>,
  actions: Actions,
) {
  const blocked = !!((modal && modal !== "selecta") || menu || customize);
  useLayoutEffect(() => {
    navigate.current = (state) => {
      let zoom = view.layout.zoom;
      for (const command of state.navigation ?? []) {
        // An open menu or dialog on the decks does not hold up the picture.
        if (command.op.startsWith("visuals.")) {
          window.dispatchEvent(
            new CustomEvent("visual-action", { detail: command.op }),
          );
          continue;
        }
        if (!canNavigate(state, blocked)) continue;
        const { op, side } = command,
          api = browser.current;
        if (actions.navigateLoad(command, state)) continue;
        if (!visibleCommand(modal, op)) continue;
        switch (op) {
          case "prevpane":
          case "nextpane":
          case "backview":
          case "browsepush":
          case "browsepress":
          case "browse":
            browse(command, api, view.patch);
            break;
          case "load":
            pressDeck(side, api, actions, state, view.patch);
            break;
          case "smart_snap":
            controllerSnap(command, state, actions);
            break;
          case "swap":
            actions.bass();
            break;
          default:
            zoom = changeView(command, view, zoom, maximumZoom);
        }
      }
      requestControl(state, byId, latest);
    };
  });
}
