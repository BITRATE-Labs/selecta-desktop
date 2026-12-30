import { useAutoplay } from "../autoplay";
import { playFromFriend } from "../friend-client";
import { isLocked, softwareFader } from "../control-choices";
import { controlKey } from "../pickup-rules";
import { MixHistory, loadedPick } from "../smart-load";
import { samePick, takePick, type QueuePick } from "../queue-pick";
import { controllerLoads } from "../select-next";
import { useAutoMix } from "../use-auto-mix";
import { useDropAlign, armDrop } from "../use-drop-align";
import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useLayoutEffect,
} from "react";
import {
  type Song,
  type Side,
  type Snapshot,
  send,
  complain,
  mayUse,
  external,
  listening,
} from "../api";
import { painted } from "../motion";
import { type EntryPoint } from "../beatport";
import { loadError } from "../deck";
import { sharedOrigin } from "../shared-browser";
import { fetchVaultTrack } from "../vault-state";
import { isComputer } from "../computer-rows";
import { supplied } from "../elsewhere";
import { offline, seeComputers } from "../computers";
import { providerReference } from "../deck-drop";
import { browserMusic } from "../browser-music";
import { type BrowserApi } from "../library";
import {
  load,
  asksFirst,
  canRequestLoad,
  loadBlock,
  firstFreeDeck,
} from "../panels";
import { asDj, runWish } from "../public-rooms";
import { rememberRow, type LoadedRow } from "../library-notes";

import type { RefObject } from "react";
import type { ShowPanel } from "./panels";

type Gesture = "double" | "shift" | "queue" | "drop" | "paused" | "midi";
type Replacement = {
  side: Side;
  song: Song;
  before: number;
  id: string;
  invite?: string;
  align?: boolean;
  midi?: boolean;
};
type PickRequest = {
  id: string;
  before: number;
  until: number;
  queue?: QueuePick;
};
type DropMap = ReturnType<typeof useDropAlign>;
type AskReplace = (replacement?: Replacement) => void;
type Recovery = {
  linkRecording: (track: Song) => void;
  show: ShowPanel;
  openBeatport: (request: EntryPoint) => void;
};

function useReplacement() {
  const [replace, askReplace] = useState<Replacement>();
  useEffect(() => {
    if (!replace) return;
    const cancel = () => askReplace(undefined);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", escape, true);
    const timer = window.setTimeout(cancel, 10000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", escape, true);
    };
  }, [replace]);
  return { replace, askReplace };
}

function stale(s: Snapshot | undefined, replace: Replacement) {
  const d = s && (s.plan ?? s.view.board).decks[replace.side];
  return !!(
    !s ||
    s.review ||
    !d?.playing ||
    d.id !== replace.id ||
    d.rev !== replace.before ||
    s.room?.invite !== replace.invite ||
    !canRequestLoad(d, s) ||
    s.checking?.[replace.side] ||
    external(s.audio, replace.side)
  );
}

function useOrigins(
  latest: RefObject<Snapshot | undefined>,
  browser: RefObject<BrowserApi | null>,
) {
  const settleLoads = useCallback(() => {
    const now = latest.current;
    if (!now || now.review) return controllerLoads.clear();
    const landed = controllerLoads.settle(
      now.view.board.decks,
      (i) => !!loadError(now, i),
    );
    for (const row of landed) browser.current?.passed(row);
  }, [latest, browser]);
  // A deck holds the address of its playlist note only for this load.
  const [origins, remember] = useState<Partial<Record<Side, LoadedRow>>>({});
  const trackLoad = useCallback(
    (side: Side, song: Song, now: Snapshot, midi: boolean) => {
      const { rev } = (now.plan ?? now.view.board).decks[side];
      const send = () => (midi ? controllerLoads.sent(side, rev) : undefined);
      const asks = asksFirst(song, now);
      const sent = asks ? undefined : send();
      return (id?: string | null) => {
        if (id) {
          const next = rememberRow(song, id, rev);
          remember((old) =>
            !next && !old[side] ? old : { ...old, [side]: next },
          );
        }
        if (!midi) return;
        const load = asks ? send() : sent;
        if (load) controllerLoads.answered(load, id ?? undefined);
        settleLoads();
      };
    },
    [settleLoads],
  );
  return { origins, trackLoad, settleLoads };
}

function glowDeck(side: Side) {
  const target = document.querySelector<HTMLElement>(
    '.deck[data-point="deck' + side + '"]',
  );
  if (!target) return;
  const glow = document.createElement("span");
  glow.className = "smartPickGlow";
  glow.ariaHidden = "true";
  target.append(glow);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pulse = glow.animate(
    { opacity: reduced ? [0.6, 0.6] : [0, 0.85, 0] },
    { duration: reduced ? 350 : 680, easing: "ease-out" },
  );
  pulse.onfinish = pulse.oncancel = () => glow.remove();
}

function finishPicks(
  s: Snapshot,
  smartPicks: Map<Side, PickRequest>,
  queue: QueuePick | undefined,
) {
  for (const [side, request] of smartPicks) {
    const deck = s.view.board.decks[side];
    if (performance.now() > request.until) {
      smartPicks.delete(side);
      continue;
    }
    if (!loadedPick(request, deck)) continue;
    smartPicks.delete(side);
    if (request.queue) {
      if (samePick(request.queue, queue))
        void send("playlist", takePick(queue)).catch(complain);
      else complain("Queue changed while the track loaded. Nothing removed.");
    }
    glowDeck(side);
  }
}

function useLoadFeedback(
  s: Snapshot | undefined,
  latest: RefObject<Snapshot | undefined>,
  replace: Replacement | undefined,
  askReplace: AskReplace,
  mixHistory: MixHistory,
  settleLoads: () => void,
  queue: QueuePick | undefined,
) {
  const smartPicks = useRef(new Map<Side, PickRequest>());
  const currentQueue = useRef(queue);
  useEffect(() => {
    if (s && !listening(s)) runWish();
  }, [s]);
  useEffect(() => seeComputers(s?.computers), [s?.computers]);
  useLayoutEffect(() => {
    latest.current = s;
    currentQueue.current = queue;
    if (replace && stale(s, replace)) askReplace(undefined);
    if (s && !s.review) {
      mixHistory.observe(s.view.board, s.view.at);
      finishPicks(s, smartPicks.current, queue);
    } else smartPicks.current.clear();
    settleLoads();
    painted();
  }, [s, mixHistory, replace, settleLoads, latest, askReplace, queue]);
  return { smartPicks, currentQueue };
}

function recover(
  row: Song,
  t: Song,
  requested: Side | undefined,
  now: Snapshot | undefined,
  { linkRecording, show, openBeatport }: Recovery,
) {
  if (
    t.unavailable &&
    providerReference(t.id) &&
    !now?.review &&
    !browserMusic.selectaFiles
  ) {
    linkRecording(t);
    show("link-recording");
    return true;
  }
  if (t.unavailable && t.beatport && !now?.review) {
    openBeatport({ track: t.beatport.id, deck: requested });
    return true;
  }
  const issue = t.unavailable || offline(t.id);
  if (issue) {
    // The list of another computer says why in the row.
    if (!isComputer(row.id) || row.away !== undefined)
      complain(t.title + " · " + issue);
    return true;
  }
  return false;
}

type Intent = {
  requested?: Side;
  gesture?: Gesture;
  align: boolean;
  elsewhere: boolean;
};
function acceptsGesture(gesture: Gesture | undefined, snapshot?: Snapshot) {
  return gesture !== "shift" || !!snapshot?.deck_settings.smart_load;
}

function loadIntent(
  t: Song,
  requested: Side | undefined,
  gesture: Gesture | undefined,
  prepareLoad: boolean,
): Intent {
  const elsewhere =
    !!sharedOrigin(t) || isComputer(t.id) || !!t.vaultEntry || !!t.friendPlay;
  const align = prepareLoad && gesture !== "paused" && !elsewhere;
  return { requested, gesture, align, elsewhere };
}

function requestDeck(
  now: Snapshot,
  t: Song,
  requested: Side,
  { align, elsewhere, gesture }: Intent,
  ask: () => boolean,
  askReplace: AskReplace,
) {
  const d = (now.plan ?? now.view.board).decks[requested];
  if (
    !canRequestLoad(d, now) ||
    now.checking?.[requested] ||
    external(now.audio, requested)
  ) {
    complain(loadBlock(d, now, requested) || "Deck unavailable");
    return "blocked";
  }
  if (d.playing && elsewhere) {
    complain(
      t.vaultEntry
        ? "Pause this deck before loading from Vault"
        : isComputer(t.id)
          ? "Pause this deck before loading a track from another computer"
          : "Pause this deck before loading a shared track",
    );
    return "blocked";
  }
  if (!mayUse(d, now) && ask()) return "handled";
  if (d.playing) {
    askReplace({
      align,
      side: requested,
      song: t,
      before: d.rev,
      id: d.id,
      invite: now.room?.invite,
      midi: gesture === "midi",
    });
    return "handled";
  }
}

function smartDeck(
  now: Snapshot,
  shown: Side[],
  mixHistory: MixHistory,
  elsewhere: boolean,
) {
  if (!now.room?.online) return;
  const board = now.view.board,
    plan = now.plan ?? board;
  return mixHistory.choose(
    board,
    plan,
    (n) =>
      shown.includes(n) &&
      !now.checking?.[n] &&
      !external(now.audio, n) &&
      mayUse(board.decks[n], now) &&
      mayUse(plan.decks[n], now),
    // A track from elsewhere only loads on a stopped deck.
    !elsewhere &&
      (now.room.role === "solo" ||
        now.room.group?.settings?.open_control != null),
  );
}

function destination(
  now: Snapshot,
  intent: Intent,
  shown: Side[],
  mixHistory: MixHistory,
  smartPicks: Map<Side, PickRequest>,
  ask: () => boolean,
) {
  const { requested, gesture, elsewhere } = intent;
  const queue = gesture === "queue";
  if (
    queue &&
    [...smartPicks.values()].some((p) => p.queue && p.until > performance.now())
  )
    return "blocked";
  const free = requested ?? firstFreeDeck(now, shown);
  const smart = free === undefined && gesture && now.deck_settings.smart_load;
  const i =
    free ?? (smart ? smartDeck(now, shown, mixHistory, elsewhere) : undefined);
  if (i === undefined) {
    if (ask()) return "handled";
    if (smart || queue)
      complain("No deck is safe to replace. Pause a deck and try again.");
    return "blocked";
  }
  return { i, smart: !!smart, queue };
}

type LoadState = {
  dropped: DropMap;
  smartPicks: RefObject<Map<Side, PickRequest>>;
  trackLoad: ReturnType<typeof useOrigins>["trackLoad"];
};

type LoadOptions = {
  align: boolean;
  midi: boolean;
  smart?: boolean;
  smartMute?: boolean;
  free?: boolean;
  pick?: PickRequest;
  autoplay?: ReturnType<ReturnType<typeof useAutoplay>>;
  replacement?: { before: number; mute: boolean };
};

function startFromBeginning(
  pending: ReturnType<typeof armDrop> | undefined,
  now: Snapshot,
) {
  return (
    pending?.start === "beginning" &&
    pending.leader == null &&
    now.room?.role === "solo"
  );
}

function startLoad(
  { dropped, smartPicks, trackLoad }: LoadState,
  i: Side,
  t: Song,
  now: Snapshot,
  {
    align,
    midi,
    smart = false,
    smartMute = false,
    free = false,
    pick,
    autoplay,
    replacement,
  }: LoadOptions,
) {
  dropped.current.delete(i);
  const pending = align
    ? armDrop(dropped.current, i, t, now, smartMute)
    : undefined;
  const track = trackLoad(i, t, now, midi);
  load(
    i,
    t,
    now,
    free,
    smart,
    replacement,
    startFromBeginning(pending, now),
    track,
    !midi && !replacement && softwareFader(),
  )
    .then((id) => {
      if (pending && id) pending.id = id;
      autoplay?.(id);
      if (!asksFirst(t, now)) track?.(id);
    })
    .catch((error) => {
      autoplay?.();
      track?.();
      if (dropped.current.get(i) === pending) dropped.current.delete(i);
      if (pick && smartPicks.current.get(i) === pick)
        smartPicks.current.delete(i);
      complain(error);
    });
}

function sendToDeck(
  state: LoadState,
  now: Snapshot,
  t: Song,
  intent: Intent,
  { i, queue, smart }: { i: Side; queue: boolean; smart: boolean },
  currentQueue: QueuePick | undefined,
  start: ReturnType<typeof useAutoplay>,
) {
  if (queue && currentQueue?.id !== t.id) return;
  const { gesture, requested, align } = intent;
  const { smartPicks } = state;
  const board = now.view.board;
  const pick = {
    id: t.id,
    before: board.decks[i].rev,
    until: performance.now() + 12000,
    queue: queue ? currentQueue : undefined,
  };
  if (
    gesture &&
    requested === undefined &&
    (now.deck_settings.smart_load || queue)
  )
    smartPicks.current.set(i, pick);
  else smartPicks.current.delete(i);
  // Only lower the fader if Live Load actually starts the deck.
  const double =
    gesture === "double" &&
    requested === undefined &&
    now.deck_settings.smart_load;
  const autoplay = double ? start(i) : undefined;
  startLoad(state, i, t, now, {
    align,
    midi: gesture === "midi",
    smart,
    autoplay,
    smartMute: double && !autoplay,
    free: requested === undefined && !smart,
    pick,
  });
  return true;
}

function confirmReplacement(
  state: LoadState,
  now: Snapshot | undefined,
  replace: Replacement,
  mute: boolean,
  autoMix: ReturnType<typeof useAutoMix>,
  prepareLoad: boolean,
) {
  const i = replace.side;
  if (
    !now ||
    now.review ||
    now.room?.invite !== replace.invite ||
    now.checking?.[i] ||
    external(now.audio, i)
  )
    return;
  if (mute && isLocked(controlKey(i, "fader"))) {
    complain("Channel fader is locked to hardware.");
    return;
  }
  if (autoMix.on) autoMix.toggle();
  state.smartPicks.current.delete(i);
  startLoad(state, i, replace.song, now, {
    align: prepareLoad && !!replace.align,
    midi: !!replace.midi,
    replacement: { before: replace.before, mute },
  });
}

function sameDestination(
  now: Snapshot,
  s: Snapshot | undefined,
  i: Side,
  before: Snapshot["view"]["board"]["decks"][number],
) {
  if (!s || s.review || s.room?.invite !== now.room?.invite || s.checking?.[i])
    return false;
  const deck = (s.plan ?? s.view.board).decks[i];
  return (
    !!deck &&
    !deck.playing &&
    deck.id === before.id &&
    deck.rev === before.rev &&
    mayUse(deck, s)
  );
}

export function useLoads(
  s: Snapshot | undefined,
  latest: RefObject<Snapshot | undefined>,
  browser: RefObject<BrowserApi | null>,
  shown: Side[],
  mixHistory: MixHistory,
  dropped: DropMap,
  prepareLoad: boolean,
  autoMix: ReturnType<typeof useAutoMix>,
  { linkRecording, show, openBeatport }: Recovery,
) {
  const { replace, askReplace } = useReplacement();
  const autoplay = useAutoplay(s, dropped, autoMix.on);
  const { origins, trackLoad, settleLoads } = useOrigins(latest, browser);
  const { smartPicks, currentQueue } = useLoadFeedback(
    s,
    latest,
    replace,
    askReplace,
    mixHistory,
    settleLoads,
    autoMix.queue,
  );
  const fetching = useRef(new Map<Side, object>());
  const put = useCallback(
    (
      requested: Side | undefined,
      row?: Song,
      gesture?: Gesture,
    ): boolean | undefined => {
      const t = row && supplied(row);
      const now = latest.current;
      if (!acceptsGesture(gesture, now)) return;
      if (
        t &&
        recover(row, t, requested, now, { linkRecording, show, openBeatport })
      )
        return;
      if (!now || !t || now.review) return;
      autoplay();
      const intent = loadIntent(t, requested, gesture, prepareLoad);
      const ask = () =>
        asDj(t.title, "load", () => put(requested, row, gesture));
      if (requested !== undefined) {
        const result = requestDeck(now, t, requested, intent, ask, askReplace);
        if (result) return result === "handled" ? true : undefined;
      }
      askReplace(undefined);
      const target = destination(
        now,
        intent,
        shown,
        mixHistory,
        smartPicks.current,
        ask,
      );
      if (typeof target === "string")
        return target === "handled" ? true : undefined;
      const { i } = target;
      fetching.current.delete(i);
      if (t.friendPlay && now.room && now.room.role !== "solo") {
        complain("You can play a friend’s Vault track on solo decks.");
        return;
      }
      if (t.vaultEntry || t.friendPlay) {
        const before = (now.plan ?? now.view.board).decks[i];
        const token = {};
        fetching.current.set(i, token);
        void (t.friendPlay ? playFromFriend(t, i) : fetchVaultTrack(t))
          .then((song) => {
            if (fetching.current.get(i) !== token) return;
            fetching.current.delete(i);
            if (!sameDestination(now, latest.current, i, before)) {
              complain(
                "The deck changed while the track was loading. Choose it again.",
              );
              return;
            }
            // A download can take a whole phrase. Never start a late track live.
            put(i, song, "paused");
          })
          .catch((e) => {
            if (fetching.current.get(i) === token) {
              fetching.current.delete(i);
              complain(e);
            }
          });
        return true;
      }
      return sendToDeck(
        { dropped, smartPicks, trackLoad },
        now,
        t,
        intent,
        target,
        currentQueue.current,
        autoplay,
      );
    },
    [
      openBeatport,
      autoplay,
      mixHistory,
      dropped,
      prepareLoad,
      shown,
      trackLoad,
      latest,
      linkRecording,
      show,
      askReplace,
      smartPicks,
      currentQueue,
    ],
  );
  const replacement = (i: Side) =>
    replace?.side === i
      ? {
          title: replace.song.title,
          cancel: () => askReplace(undefined),
          confirm: (mute: boolean) => {
            askReplace(undefined);
            autoplay();
            confirmReplacement(
              { dropped, smartPicks, trackLoad },
              latest.current,
              replace,
              mute,
              autoMix,
              prepareLoad,
            );
          },
        }
      : undefined;
  return { put, replacement, origins };
}
