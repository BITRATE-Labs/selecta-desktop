import { creditOf } from "../display-credits";
import { useAutoplay } from "../autoplay";
import { playFromFriend } from "../friend-client";
import { isLocked } from "../control-choices";
import { controlKey } from "../pickup-rules";
import { MixHistory, loadedPick } from "../smart-load";
import { SmartSwap, type SwapAnswer } from "../smart-swap";
import { getSetting } from "../settings-store";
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
import { downloadable, type EntryPoint } from "../beatport";
import { BeatportStep } from "../beatport-load";
import { showFetch } from "../deck-fetch";
import { loadError } from "../deck";
import { sharedOrigin } from "../shared-browser";
import { fetchVaultTrack } from "../vault-state";
import { isComputer } from "../computer-rows";
import { supplied } from "../elsewhere";
import { offline, seeComputers } from "../computers";
import { providerReference } from "../deck-drop";
import { browserMusic } from "../browser-music";
import { type BrowserApi } from "../library";
import { load, asksFirst, loadBlock, firstFreeDeck } from "../panels";
import { asDj, runWish } from "../public-rooms";
import { rememberRow, type LoadedRow } from "../library-notes";

import type { RefObject } from "react";
import type { ShowPanel } from "./panels";
import {
  type AskReplace,
  type Replacement,
  inMix,
  stale,
  useReplacement,
} from "./load-prompt";
import type { LoadReplacement } from "../deck-load";

type Gesture =
  "double" | "shift" | "queue" | "drop" | "paused" | "midi" | "stage";
type PickRequest = {
  id: string;
  before: number;
  until: number;
  queue?: QueuePick;
};
type DropMap = ReturnType<typeof useDropAlign>;
type Recovery = {
  linkRecording: (track: Song) => void;
  show: ShowPanel;
  openBeatport: (request: EntryPoint) => void;
  downloadTrack: (song: Song, show: (state: string) => void) => Promise<Song>;
};
/** The file is not on this computer yet. */
const comesLate = (t: Song) =>
  !!t.vaultEntry || !!t.friendPlay || downloadable(t);

function useOrigins(
  latest: RefObject<Snapshot | undefined>,
  browser: RefObject<BrowserApi | null>,
) {
  const [swaps] = useState(() => new SmartSwap());
  const settleLoads = useCallback(() => {
    const now = latest.current;
    swaps.settle(now, getSetting("controller.smartSwap"), (edit) => {
      void send("midi_decks", edit).catch(complain);
    });
    if (!now || now.review) return controllerLoads.clear();
    const landed = controllerLoads.settle(
      now.view.board.decks,
      (i) => !!loadError(now, i),
    );
    for (const row of landed) browser.current?.passed(row);
  }, [latest, browser, swaps]);
  // A deck holds the address of its playlist note only for this load.
  const [origins, remember] = useState<Partial<Record<Side, LoadedRow>>>({});
  const trackLoad = useCallback(
    (
      side: Side,
      song: Song,
      now: Snapshot,
      midi: boolean,
      swap?: SwapAnswer,
    ) => {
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
        swap?.(id);
        if (swap && !midi) settleLoads();
        if (!midi) return;
        const load = asks ? send() : sent;
        if (load) controllerLoads.answered(load, id ?? undefined);
        settleLoads();
      };
    },
    [settleLoads],
  );
  return { origins, trackLoad, settleLoads, swaps };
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
  { linkRecording, show, openBeatport }: Omit<Recovery, "downloadTrack">,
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
  if (downloadable(t)) return false;
  if (t.unavailable && t.beatport && !now?.review) {
    openBeatport({ track: t.beatport.id, deck: requested });
    return true;
  }
  const issue = t.unavailable || offline(t.id);
  if (issue) {
    // The list of another computer says why in the row.
    if (!isComputer(row.id) || row.away !== undefined)
      complain(creditOf(t).title + " · " + issue);
    return true;
  }
  return false;
}

type Intent = {
  swap?: SwapAnswer;
  requested?: Side;
  gesture?: Gesture;
  align: boolean;
  elsewhere: boolean;
  replacement?: LoadReplacement;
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
  const elsewhere = !!sharedOrigin(t) || isComputer(t.id) || comesLate(t);
  const align =
    prepareLoad && gesture !== "paused" && gesture !== "stage" && !elsewhere;
  return { requested, gesture, align, elsewhere };
}

function liveReplacement(
  now: Snapshot,
  requested: Side,
  t: Song,
  intent: Intent,
  askReplace: AskReplace,
) {
  const d = (now.plan ?? now.view.board).decks[requested];
  // Recheck the selection once the file is actually available.
  if (!d.playing || comesLate(t)) return;
  if (getSetting("load.offMaster") && !inMix(now, requested)) {
    intent.replacement = { before: d.rev, mute: false, offMasterOnly: true };
    return;
  }
  askReplace({
    align: intent.align,
    side: requested,
    song: t,
    before: d.rev,
    id: d.id,
    invite: now.room?.invite,
    midi: intent.gesture === "midi",
  });
  return "handled";
}

function requestDeck(
  now: Snapshot,
  t: Song,
  requested: Side,
  intent: Intent,
  ask: () => boolean,
  askReplace: AskReplace,
) {
  const blocked = loadBlock(now, requested);
  if (blocked) {
    complain(blocked);
    return "blocked";
  }
  const d = (now.plan ?? now.view.board).decks[requested];
  if (!mayUse(d, now) && ask()) return "handled";
  return liveReplacement(now, requested, t, intent, askReplace);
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
      getSetting("load.offMaster") &&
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
  fetching: PendingSources,
  ask: () => boolean,
) {
  const { requested, gesture, elsewhere } = intent;
  const queue = gesture === "queue";
  if (
    queue &&
    [...smartPicks.values()].some((p) => p.queue && p.until > performance.now())
  )
    return "blocked";
  const free =
    requested ??
    firstFreeDeck(
      now,
      shown.filter((i) => !fetching.has(i)),
    ) ??
    firstFreeDeck(now, shown);
  const smart = free === undefined && gesture && now.deck_settings.smart_load;
  const i =
    free ?? (smart ? smartDeck(now, shown, mixHistory, elsewhere) : undefined);
  if (i === undefined) {
    if (ask()) return "handled";
    if (smart || queue)
      complain("No deck is safe to replace. Pause a deck and try again.");
    else if (gesture) complain("Every deck is loaded. Choose a deck.");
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
  swap?: SwapAnswer;
  align: boolean;
  midi: boolean;
  smart?: boolean;
  smartMute?: boolean;
  free?: boolean;
  pick?: PickRequest;
  autoplay?: ReturnType<ReturnType<typeof useAutoplay>>;
  replacement?: LoadReplacement;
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
    swap,
    pick,
    autoplay,
    replacement,
  }: LoadOptions,
) {
  dropped.current.delete(i);
  const pending = align
    ? armDrop(
        dropped.current,
        i,
        t,
        now,
        smartMute,
        // Off Master or loaded muted, nobody hears it start.
        !!replacement && !replacement.offMasterOnly && !replacement.mute,
      )
    : undefined;
  const track = trackLoad(i, t, now, midi, swap);
  load(
    i,
    t,
    now,
    free,
    smart,
    replacement,
    startFromBeginning(pending, now),
    track,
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
    swap: intent.swap,
    replacement: intent.replacement,
    align,
    midi: gesture === "midi",
    smart,
    autoplay,
    smartMute: double && !autoplay,
    free: gesture === "stage" || (requested === undefined && !smart),
    pick,
  });
  return true;
}

function confirmReplacement(
  state: LoadState,
  swaps: SmartSwap,
  now: Snapshot,
  replace: Replacement,
  mute: boolean,
  autoMix: ReturnType<typeof useAutoMix>,
  prepareLoad: boolean,
) {
  const i = replace.side;
  if (mute && isLocked(controlKey(i, "fader"))) {
    complain("Channel fader is locked to hardware.");
    return;
  }
  if (autoMix.on) autoMix.toggle();
  state.smartPicks.current.delete(i);
  startLoad(state, i, replace.song, now, {
    swap: swaps.begin(
      now,
      i,
      !replace.midi && getSetting("controller.smartSwap"),
    ),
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
    deck.playing === before.playing &&
    deck.id === before.id &&
    deck.rev === before.rev &&
    mayUse(deck, s)
  );
}

function beginSwap(
  swaps: SmartSwap,
  now: Snapshot,
  i: Side,
  { gesture, requested }: Intent,
) {
  const manual =
    requested !== undefined ||
    (now.deck_settings.smart_load &&
      (gesture === "shift" || gesture === "double"));
  return swaps.begin(
    now,
    i,
    getSetting("controller.smartSwap") &&
      manual &&
      gesture !== "queue" &&
      gesture !== "stage" &&
      gesture !== "midi",
  );
}

// Files can finish downloading after the DJ picks a different track.
// Only the newest request for that deck may re-enter the load flow.
class PendingSources {
  private requests = new Map<Side, { swap?: SwapAnswer }>();
  has(i: Side) {
    return this.requests.has(i);
  }
  cancel(i: Side) {
    this.requests.get(i)?.swap?.();
    this.end(i);
  }
  private end(i: Side) {
    this.requests.delete(i);
    showFetch(i);
  }
  clear() {
    for (const i of this.requests.keys()) this.cancel(i);
  }
  async fetch(
    t: Song,
    i: Side,
    now: Snapshot,
    latest: RefObject<Snapshot | undefined>,
    swap: SwapAnswer | undefined,
    downloadTrack: Recovery["downloadTrack"],
    ready: (song: Song) => void,
    failed: (error: unknown) => void,
  ) {
    const before = (now.plan ?? now.view.board).decks[i];
    const token = { swap };
    this.requests.set(i, token);
    const { title } = creditOf(t);
    const show = (state: string) => {
      if (this.requests.get(i) === token) showFetch(i, state + " · " + title);
    };
    show("Downloading");
    let song: Song;
    try {
      song = await (t.friendPlay
        ? playFromFriend(t, i)
        : t.vaultEntry
          ? fetchVaultTrack(t)
          : downloadTrack(t, show));
    } catch (e) {
      if (this.requests.get(i) === token) {
        this.cancel(i);
        failed(e);
      }
      return;
    }
    if (this.requests.get(i) !== token) return;
    this.end(i);
    if (!sameDestination(now, latest.current, i, before)) {
      swap?.();
      complain(
        "The deck changed while the track was loading. Choose it again.",
      );
      return;
    }
    ready(song);
  }
}

// Staging several tracks targets specific empty decks. Reserve emptiness
// through the engine too, even if another load arrives after this check.
function canStage(
  now: Snapshot | undefined,
  t: Song,
  requested: Side | undefined,
) {
  return (
    !!now &&
    requested !== undefined &&
    firstFreeDeck(now, [requested]) === requested &&
    !!t.path &&
    !t.unavailable &&
    !t.vaultEntry &&
    !t.friendPlay &&
    !t.remote &&
    !sharedOrigin(t) &&
    !isComputer(t.id) &&
    !asksFirst(t, now)
  );
}

function resolveLoad(
  now: Snapshot | undefined,
  row: Song | undefined,
  requested: Side | undefined,
  gesture: Gesture | undefined,
  recovery: Omit<Recovery, "downloadTrack">,
) {
  if (!row || !acceptsGesture(gesture, now)) return;
  const t = supplied(row);
  if (gesture === "stage" && !canStage(now, t, requested)) return;
  if (!recover(row, t, requested, now, recovery)) return t;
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
  { linkRecording, show, openBeatport, downloadTrack }: Recovery,
) {
  const { replace, choice, askReplace, askAfterFetch, navigate, answer } =
    useReplacement();
  const autoplay = useAutoplay(s, dropped, autoMix.on);
  const { origins, trackLoad, settleLoads, swaps } = useOrigins(
    latest,
    browser,
  );
  const { smartPicks, currentQueue } = useLoadFeedback(
    s,
    latest,
    replace,
    askReplace,
    mixHistory,
    settleLoads,
    autoMix.queue,
  );
  const [fetching] = useState(() => new PendingSources());
  const put = useCallback(
    (
      requested: Side | undefined,
      row?: Song,
      gesture?: Gesture,
      previous?: Pick<Intent, "swap">,
      controllerState?: Snapshot,
    ): boolean | undefined => {
      const now = controllerState ?? latest.current;
      const t = resolveLoad(now, row, requested, gesture, {
        linkRecording,
        show,
        openBeatport,
      });
      if (!now || !t || now.review) return;
      autoplay();
      const intent = loadIntent(t, requested, gesture, prepareLoad);
      const ask = () =>
        asDj(creditOf(t).title, "load", () => put(requested, row, gesture));
      const chooseTarget = () => {
        if (requested !== undefined) {
          const result = requestDeck(
            now,
            t,
            requested,
            intent,
            ask,
            previous ? askAfterFetch : askReplace,
          );
          if (result === "handled") fetching.cancel(requested);
          if (result) return result;
        }
        if (!previous) askReplace(undefined);
        return destination(
          now,
          intent,
          shown,
          mixHistory,
          smartPicks.current,
          fetching,
          ask,
        );
      };
      const target = chooseTarget();
      if (typeof target === "string")
        return target === "handled" ? true : undefined;
      const { i } = target;
      fetching.cancel(i);
      if (t.friendPlay && now.room && now.room.role !== "solo") {
        complain("You can play a friend’s Vault track on solo decks.");
        return;
      }
      intent.swap = previous ? previous.swap : beginSwap(swaps, now, i, intent);
      if (comesLate(t)) {
        // A download can take a whole phrase. Never start a late track live.
        void fetching.fetch(
          t,
          i,
          now,
          latest,
          intent.swap,
          downloadTrack,
          (song) => put(i, song, "paused", { swap: intent.swap }),
          (e) => {
            if (e instanceof BeatportStep)
              openBeatport({
                track: t.beatport!.id,
                deck: i,
                problem: e.message,
                downloads: e.downloads,
              });
            else complain(e);
          },
        );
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
      downloadTrack,
      autoplay,
      mixHistory,
      dropped,
      prepareLoad,
      shown,
      trackLoad,
      swaps,
      latest,
      linkRecording,
      show,
      askReplace,
      askAfterFetch,
      fetching,
      smartPicks,
      currentQueue,
    ],
  );
  function accept(now: Snapshot, track: Replacement, mute: boolean) {
    autoplay();
    confirmReplacement(
      { dropped, smartPicks, trackLoad },
      swaps,
      now,
      track,
      mute,
      autoMix,
      prepareLoad,
    );
  }
  const replacement = (i: Side) =>
    replace?.side === i && s && choice
      ? {
          title: creditOf(replace.song).title,
          inMix: inMix(s, i),
          choice,
          cancel: () => answer(latest.current, replace, "cancel", accept),
          confirm: (mute: boolean) =>
            answer(latest.current, replace, mute ? "mute" : "load", accept),
        }
      : undefined;
  const navigateLoad = (
    command: NonNullable<Snapshot["navigation"]>[number],
    state: Snapshot,
  ) => navigate(command, state, accept);
  function cancelStarts(unload: boolean) {
    autoplay();
    dropped.current.clear();
    // A pending cloud fetch can finish in the cache after Unload all.
    if (unload) fetching.clear();
  }
  return { put, replacement, navigateLoad, origins, cancelStarts };
}
