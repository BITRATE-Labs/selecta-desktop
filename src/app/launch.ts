import { useUsagePending, useUsageUnseen } from "../analytics-ui";
import { startsRoom } from "../startup-room";
import { desktopSetup, setupHistory } from "../first-run";
import { hasFeatureSteps } from "../feature-steps";
import { offerSetup } from "../first-run-rules";
import { deskInvite } from "../room-link";
import { withPeople } from "../room-control";
import { useState, useRef, useEffect } from "react";
import { type Snapshot, type Library } from "../api";
import { asksAtLaunch, useUpdateCheck } from "../updates";
import { useBroadcastActive } from "../broadcast";
import { useUnseenNotes } from "../whats-new";
import { type SettingsSection } from "../settings";
import { type Pane } from "../layout";

import type { Panel, ShowPanel } from "./panels";

type Setup = ReturnType<typeof useSetup>;
type Prompts = {
  usage: boolean;
  update: boolean;
  notes: boolean;
  movedOn: boolean;
};

export function useSetup() {
  const [priorSetup] = useState(setupHistory);
  const [setupStep, stepSetup] = useState<1 | 2>(1);
  const returnSetup = useRef(false);
  const [checkedSetup, checkSetup] = useState(false);
  const [incomingRoom, setIncomingRoom] = useState("");
  useEffect(() => {
    function receive() {
      const code = deskInvite(location.hash);
      if (code) setIncomingRoom(code);
    }
    window.addEventListener("hashchange", receive);
    return () => window.removeEventListener("hashchange", receive);
  }, []);
  return {
    priorSetup,
    setupStep,
    stepSetup,
    returnSetup,
    checkedSetup,
    checkSetup,
    incomingRoom,
    setIncomingRoom,
  };
}

function isOccupied(s: Snapshot | undefined, streaming: boolean | undefined) {
  return !!(
    streaming ||
    withPeople(s?.room) ||
    s?.review ||
    s?.record ||
    s?.view.board.decks.some((d) => d.playing)
  );
}

function deferNotesFor(modal: Panel) {
  return modal && modal !== "usage-choice" && modal !== "update-offer";
}

function dismissPrompts(
  may: Prompts,
  deferNotes: boolean,
  occupied: boolean,
  incomingRoom: string,
  modal: Panel,
  updateAnswered: boolean,
  updateFound: boolean,
) {
  // Once the DJ gets to work, keep the notes for a later quiet start.
  if (deferNotes) may.notes = false;
  if (occupied) may.usage = may.update = false;
  // Never hold an offer over until a pause, a later check or the close of
  // a dialog the DJ opened. The one-time usage choice still goes first.
  if (
    incomingRoom ||
    (modal && modal !== "usage-choice") ||
    (updateAnswered && !updateFound)
  )
    may.update = false;
}

function offerNews(
  may: Prompts,
  mayAsk: boolean,
  readyForNews: boolean,
  notesDue: boolean,
  features: boolean,
  show: ShowPanel,
) {
  if (mayAsk && readyForNews && notesDue && may.notes && !may.movedOn) {
    may.notes = false;
    if (
      !document.hidden &&
      !document.querySelector("dialog[open],.menuList,.tempoMenu")
    )
      show(features ? "features" : "whats-new");
  }
}

function useUsagePrompt(s: Snapshot | undefined, returning: boolean) {
  const [usageTimedOut, skipUsage] = useState(false);
  const askUsage = useUsageUnseen() && returning && !usageTimedOut;
  const usagePending = useUsagePending() && !!s && returning && !usageTimedOut;
  // A stuck local availability check must not stall a startup room or an
  // update offer. Leave the unanswered usage choice for a future launch.
  useEffect(() => {
    if (!usagePending) return;
    const timer = window.setTimeout(() => skipUsage(true), 3000);
    return () => window.clearTimeout(timer);
  }, [usagePending]);
  return { askUsage, usagePending };
}

function useLaunchPrompts(
  returning: boolean,
  quiet: boolean,
  modal: Panel,
  notesDue: boolean,
) {
  const { updateAnswered, updateFound } = useUpdateCheck(quiet);
  const [waited, stopWaiting] = useState(false);
  // Installed notes are local. Give a pending update the first chance at
  // the dialog, without making an offline launch wait for a network timeout.
  useEffect(() => {
    if (!desktopSetup || !notesDue || updateAnswered || waited) return;
    const timer = window.setTimeout(() => stopWaiting(true), 1200);
    return () => window.clearTimeout(timer);
  }, [notesDue, updateAnswered, waited]);
  const readyForNews = !desktopSetup || updateAnswered || waited;
  const [startingRoom] = useState(startsRoom);
  const [offerUpdate] = useState(
    () => returning && !startingRoom && asksAtLaunch(),
  );
  const asks = useRef({
    usage: true,
    update: offerUpdate,
    notes: !startingRoom,
    movedOn: false,
  });
  // If a slow launch check catches up after the DJ has moved on, leave
  // the offer in the title bar. Answering the usage prompt doesn't count.
  useEffect(() => {
    const updating = asks.current.update && (!updateAnswered || updateFound);
    if (modal || !(updating || (asks.current.notes && notesDue))) return;
    const movedOn = () => {
      asks.current.movedOn = true;
    };
    window.addEventListener("pointerdown", movedOn, true);
    window.addEventListener("keydown", movedOn, true);
    window.addEventListener("blur", movedOn);
    return () => {
      window.removeEventListener("pointerdown", movedOn, true);
      window.removeEventListener("keydown", movedOn, true);
      window.removeEventListener("blur", movedOn);
    };
  }, [modal, updateAnswered, updateFound, notesDue]);
  return { asks, updateAnswered, updateFound, readyForNews };
}

function useSetupOffer(
  { checkedSetup, checkSetup, priorSetup }: Setup,
  s: Snapshot | undefined,
  lib: Library,
  readingLibrary: boolean,
  occupied: boolean,
  modal: Panel,
  show: ShowPanel,
) {
  useEffect(() => {
    if (checkedSetup || !s || readingLibrary || lib.generation == null) return;
    checkSetup(true);
    if (
      offerSetup({
        ...priorSetup,
        desktop: desktopSetup,
        invite: !!deskInvite(location.hash),
        qa: !!lib.qa && lib.qa !== "profiles-one",
        active: !!modal || occupied,
      })
    )
      show("welcome");
  }, [
    checkedSetup,
    s,
    readingLibrary,
    lib.generation,
    lib.qa,
    modal,
    occupied,
    priorSetup,
    checkSetup,
    show,
  ]);
}

function readyToAsk(
  checkedSetup: boolean,
  readingLibrary: boolean,
  audioSettled: boolean,
  modal: Panel,
  incomingRoom: string,
  occupied: boolean,
) {
  return (
    checkedSetup &&
    !readingLibrary &&
    audioSettled &&
    !modal &&
    !incomingRoom &&
    !occupied
  );
}

export function useLaunch(
  setup: Setup,
  s: Snapshot | undefined,
  lib: Library,
  readingLibrary: boolean,
  audioSettled: boolean,
  modal: Panel,
  show: ShowPanel,
  {
    performance,
    settings,
    customize,
    menu,
  }: {
    performance: boolean;
    settings?: SettingsSection;
    customize?: Pane;
    menu: boolean;
  },
) {
  const toolsOpen = !!(performance || settings || customize || menu);
  const { checkedSetup, priorSetup, incomingRoom } = setup;
  const streaming = useBroadcastActive();
  const occupied = isOccupied(s, streaming);
  useSetupOffer(setup, s, lib, readingLibrary, occupied, modal, show);
  // A launch asks one thing at a time, and nothing once the DJ is busy.
  const mayAsk = readyToAsk(
    checkedSetup,
    readingLibrary,
    audioSettled,
    modal,
    incomingRoom,
    occupied,
  );
  // A new profile has just been through the setup: ask at its next start.
  const returning = !!(priorSetup.seen || priorSetup.previousLayout);
  const [newFeatures] = useState(
    () => desktopSetup && returning && hasFeatureSteps(),
  );
  // An optional setup step must not take the place of an upgrade's notes.
  const unread = useUnseenNotes();
  const features = newFeatures && !lib.qa && !unread;
  const notesDue = unread || features;
  const deferNotes = !!(
    occupied ||
    toolsOpen ||
    incomingRoom ||
    (s?.room && s.room.role !== "solo") ||
    deferNotesFor(modal)
  );
  const { askUsage, usagePending } = useUsagePrompt(s, returning);
  const quiet = !!s && !occupied && streaming !== undefined;
  const { asks, updateAnswered, updateFound, readyForNews } = useLaunchPrompts(
    returning,
    quiet,
    modal,
    notesDue,
  );
  useEffect(() => {
    const may = asks.current;
    dismissPrompts(
      may,
      deferNotes,
      occupied,
      incomingRoom,
      modal,
      updateAnswered,
      updateFound,
    );
    if (!quiet || modal || incomingRoom || usagePending) return;
    if (askUsage && may.usage) {
      if (!mayAsk) return;
      may.usage = false;
      show("usage-choice");
    } else if (updateFound && may.update && !may.movedOn) {
      may.update = false;
      show("update-offer");
    } else offerNews(may, mayAsk, readyForNews, notesDue, features, show);
  }, [
    mayAsk,
    readyForNews,
    askUsage,
    deferNotes,
    notesDue,
    features,
    usagePending,
    occupied,
    quiet,
    modal,
    incomingRoom,
    updateAnswered,
    updateFound,
    asks,
    show,
  ]);
  return { quiet, usagePending, askUsage };
}
