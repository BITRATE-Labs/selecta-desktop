import { runAgentRequest } from "../agent-app";
import { deskActivity, onIdleChange, slowReads } from "../activity";
import { voiceSnapshot } from "../voice-store";
import { micMeters } from "../audio-routing";
import { refreshSettings, getSetting } from "../settings-store";
import { useRef, useEffect } from "react";
import {
  blank,
  settingsChanged,
  sides,
  type Snapshot,
  type Library,
  send,
  complain,
  show,
  roomNotice,
} from "../api";
import { DeskRefresh } from "../desk-view";
import { followMotion, wakeMotion } from "../motion";
import {
  answerPresses,
  awaited,
  pressedOnDesk,
  type DeskPress,
} from "../play-press";
import { type BrowserApi } from "../library";
import { reconcilePlays } from "../music";
import { movePointers } from "../pointers";
import { roomSnapshot } from "../public-rooms";
import { roomDeckSync } from "../room-decks";
import { SessionPlays } from "../session-plays";
import { observeHistory } from "../history-store";

import type { RefObject, Dispatch, SetStateAction } from "react";

export function useFeedState() {
  const timer = useRef(0),
    last = useRef(0),
    launched = useRef(false);
  return { timer, last, launched };
}

function followSnapshot(x: Snapshot) {
  followMotion(
    true,
    x.review?.playing ??
      (awaited(x) ||
        x.view.board.decks.some((d) => d.playing || !!d.jog?.frames)),
    !!x.review,
  );
  if (x.agent_request) void runAgentRequest(x.agent_request);
}

function refreshPreferences(
  revision: number | undefined,
  previous: number | undefined,
) {
  if (revision === undefined || revision === previous) return previous;
  if (previous !== undefined) {
    void refreshSettings().catch(complain);
    window.dispatchEvent(new Event(settingsChanged));
  }
  return revision;
}

const followRoom = roomDeckSync(send, complain, () =>
  getSetting("room.joinDecks"),
);
function showRoom(x: Snapshot, last: RefObject<number>) {
  roomSnapshot(x.room, x.view.board.decks);
  movePointers(x.room?.group?.pointers);
  followRoom(x, performance.now());
  voiceSnapshot(x);
  for (const draw of micMeters) draw(x);
  if (x.room && x.room.notice !== last.current) {
    last.current = x.room.notice;
    if (last.current) roomNotice(x.room);
  }
  if (x.reanalysis) show(x.reanalysis);
  if (x.warning) complain(x.warning);
}

// Reading the whole library stops the window for a moment. While a deck plays,
// changes that nobody asked for are read together: analysis, linked sources and
// files that arrive by themselves.
const libraryRest = 20_000;
// Files from another computer arrive by the hundred. Two steps each.
const quietRest = 2_000;
export function libraryReads() {
  let last: Pick<Snapshot, "generation" | "asked" | "importing"> | undefined;
  let since: number | undefined;
  let read = -Infinity;
  return (x: Snapshot, now: number) => {
    const { generation, asked, importing } = x;
    // The library was asked for before the first snapshot. Compare them once.
    if (generation !== last?.generation) since ??= now;
    const wanted =
      asked === undefined ||
      asked !== last?.asked ||
      (!!last?.importing.active && !importing.active) ||
      (now - read >= quietRest && !x.view.board.decks.some((d) => d.playing));
    last = { generation, asked, importing };
    if (since === undefined || (!wanted && now - since < libraryRest))
      return false;
    since = undefined;
    read = now;
    return true;
  };
}

type Feed = {
  reload: (want?: { seen: number }) => Promise<void>;
  library: Dispatch<SetStateAction<Library>>;
  sessionPlays: SessionPlays;
  setPlayed: (ids: ReadonlySet<string>) => void;
  browser: RefObject<BrowserApi | null>;
  navigate: RefObject<(state: Snapshot) => void>;
  say: (text: string) => void;
  set: (state: Snapshot) => void;
};

export function useDeskFeed(
  { timer, last }: ReturnType<typeof useFeedState>,
  settingsWarning: string,
  {
    reload,
    library,
    sessionPlays,
    setPlayed,
    browser,
    navigate,
    say,
    set,
  }: Feed,
) {
  useEffect(() => {
    function notify(e: Event) {
      say((e as CustomEvent<string>).detail);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => say(""), 3200);
    }
    window.addEventListener("notice", notify);
    if (settingsWarning) complain(settingsWarning);
    void reload();
    let running = true,
      id = 0;
    const libraryDue = libraryReads();
    let settingsRev: number | undefined,
      counts = "";
    const refresh = new DeskRefresh();
    let reading = false,
      requested = false;
    let seen: Snapshot | undefined;
    let loading: number | undefined;
    function apply(x: Snapshot) {
      answerPresses(x, performance.now());
      seen = x;
      followSnapshot(x);
      observeHistory(x);
      // A setting or room changed, maybe by an agent: views that read
      // once when they open read again.
      settingsRev = refreshPreferences(x.settings_rev, settingsRev);
      if ((x.navigation?.length || x.press) && !x.review) navigate.current(x);
      if (libraryDue(x, performance.now())) void reload({ seen: x.generation });
      const recent = JSON.stringify(x.recent);
      if (recent !== counts) {
        counts = recent;
        if (sessionPlays.observe(x.recent)) setPlayed(sessionPlays.ids);
        library((prev) => reconcilePlays(prev, x.recent));
      }
      const focused = document.activeElement;
      browser.current?.observeFocus(focused);
      if (refresh.update(x, performance.now(), focused)) set(x);
      showRoom(x, last);
    }
    async function read() {
      if (!running) return;
      if (reading) {
        requested = true;
        return;
      }
      reading = true;
      requested = false;
      let delay = 32;
      try {
        const x = await send<Snapshot>("snapshot", { navigation: true });
        if (!running) return;
        deskActivity(x);
        if (slowReads()) delay = 250;
        else if (x.review && !x.review.playing) delay = 150;
        apply(x);
        // A press waits for this answer, or a track that is almost here.
        const now = performance.now();
        loading = x.view.board.decks.some((d) => d.id !== blank && !d.length)
          ? (loading ?? now)
          : undefined;
        if (awaited(x) || (loading && now - loading < 1500)) delay = 8;
      } catch (e) {
        complain(e);
      }
      reading = false;
      if (running) id = window.setTimeout(read, requested ? 0 : delay);
    }
    void read();
    const wake = () => wakeMotion();
    const action = () => {
      wakeMotion();
      window.clearTimeout(id);
      void read();
    };
    const pressed = (e: Event) => {
      if (seen && !seen.review)
        pressedOnDesk(seen, (e as CustomEvent<DeskPress>).detail);
      action();
    };
    const off = onIdleChange((asleep) => {
      if (!asleep) action();
    });
    window.addEventListener("desk-changed", action);
    window.addEventListener("desk-press", pressed);
    window.addEventListener("pointerdown", wake, true);
    window.addEventListener("keydown", wake, true);
    return () => {
      off();
      followMotion(false, false);
      window.removeEventListener("desk-changed", action);
      window.removeEventListener("desk-press", pressed);
      window.removeEventListener("pointerdown", wake, true);
      window.removeEventListener("keydown", wake, true);
      running = false;
      window.clearTimeout(id);
      window.removeEventListener("notice", notify);
    };
  }, [
    timer,
    last,
    settingsWarning,
    reload,
    library,
    sessionPlays,
    setPlayed,
    browser,
    navigate,
    say,
    set,
  ]);
}

export function usePaintedSnapshot(s: Snapshot | undefined) {
  useEffect(() => {
    if (!s?.record?.[1]) return;
    // Report the committed snapshot only after a paint opportunity. Do not infer it from the audio clock.
    const token = s.token;
    const board = structuredClone(s.view.board);
    const phones = structuredClone(s.view.phones);
    const values = new Map<string, number>();
    document.querySelectorAll<HTMLElement>("[data-signal]").forEach((el) => {
      values.set(el.dataset.signal!, Number(el.dataset.shown));
    });
    for (const i of sides.slice(0, board.decks.length)) {
      const d = board.decks[i];
      for (const k of [
        "pitch",
        "trim",
        "low",
        "mid",
        "high",
        "color",
        "fader",
      ] as const)
        d[k] = values.get(i + "." + k) ?? d[k];
    }
    board.cross = values.get("cross") ?? board.cross;
    board.master = values.get("master") ?? board.master;
    phones.blend = values.get("blend") ?? phones.blend;
    phones.level = values.get("level") ?? phones.level;
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        send("shown", { token, board, phones }).catch(complain),
      ),
    );
  }, [s]);
}

export function useTrial(
  s: Snapshot | undefined,
  lib: Library,
  launched: RefObject<boolean>,
) {
  useEffect(() => {
    if (!s || !lib.qa || launched.current) return;
    launched.current = true;
    void import("../trial").then(({ trial }) => trial(lib.qa)).catch(complain);
  }, [lib.qa, s, launched]);
}
