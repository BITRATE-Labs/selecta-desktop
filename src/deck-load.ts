import { isComputer } from "./computer-rows";
import { computerLoad, offline } from "./computers";
import { borrowedCopy } from "./room-copies";
import { sharedOrigin } from "./shared-browser";
import { sharedLoad } from "./sharing";
import { sourceEpoch, rowSource } from "./rekordbox";
import {
  type Side,
  type Snapshot,
  type Song,
  type Deck,
  blank,
  external,
  issue,
  letter,
  mayAsk,
  mayUse,
  send,
  sides,
} from "./api";

function jogActive(d: Deck) {
  return d.jog?.touch || d.jog?.frames || d.jog?.reverse;
}

export function canLoad(d: Deck, s: Snapshot) {
  return !d.playing && canRequestLoad(d, s);
}
export function canRequestLoad(d: Deck, s: Snapshot) {
  return (
    (!d.playing || (d.length > 0 && !d.offered)) &&
    !d.holding &&
    !jogActive(d) &&
    (mayUse(d, s) || mayAsk(d, s)) &&
    s.room?.online
  );
}
// Check the request here. Replacing a playing track still requires a decision
// about the signal on Master, and a revision check when the choice arrives.
export function loadBlock(s: Snapshot, i: Side) {
  if (s.review) return "Exit review before loading a track";
  if (s.checking?.[i])
    return (
      "Deck " + letter(i) + " is checking a file. Try again when it finishes."
    );
  if (external(s.audio, i))
    return "Turn off the line input on deck " + letter(i) + " before loading";
  const d = (s.plan ?? s.view.board).decks[i];
  if (canRequestLoad(d, s)) return "";
  const deck = "Deck " + letter(i);
  return d.holding
    ? deck + " is held on Cue. Release it before loading"
    : jogActive(d)
      ? deck + " is still moving from the jog wheel. Try again"
      : d.owner && d.owner !== s.room?.role
        ? deck + " belongs to another DJ"
        : deck + " cannot load a track right now";
}
// All entry points use the same rule. The desk checks again when accepting
// a request, including reservations for files still being read.
export function firstFreeDeck(s: Snapshot, available: Side[] = sides) {
  if (s.review) return undefined;
  return available.find((i) => {
    const d = (s.plan || s.view.board).decks[i];
    return (
      d.id === blank &&
      s.view.board.decks[i].id === blank &&
      !s.checking?.[i] &&
      !s.copying?.[i] &&
      !external(s.audio, i) &&
      mayUse(d, s) &&
      canLoad(d, s)
    );
  });
}
/** The DJ confirms these before anyone in the room hears them. */
export const asksFirst = (song: Song, s: Snapshot) =>
  !!s.room?.group &&
  !sharedOrigin(song) &&
  !!(song.privateTrack || song.privateList);

export type LoadReplacement = {
  before: number;
  mute: boolean;
  offMasterOnly?: boolean;
};

function loadRefusal(
  d: Deck,
  s: Snapshot,
  smart: boolean,
  replace?: LoadReplacement,
) {
  if (
    replace &&
    (!d.playing || d.rev !== replace.before || !canRequestLoad(d, s))
  )
    return "Deck changed. Choose the track again.";
  if (
    !replace &&
    !canLoad(d, s) &&
    !(smart && d.playing && d.fader === 0 && mayUse(d, s))
  )
    return "Pause or take this deck first";
}

type LoadRequest = {
  i: Side;
  song: Song;
  d: Deck;
  emptyOnly: boolean;
  smart: boolean;
  replace?: LoadReplacement;
  startAtZero: boolean;
  soloFader: boolean;
};

function loadLocal({
  i,
  song,
  d,
  emptyOnly,
  smart,
  replace,
  startAtZero,
  soloFader,
}: LoadRequest) {
  if (rowSource(song.id))
    return send<string | null>("pick_native", {
      side: i,
      key: song.id,
      epoch: sourceEpoch(song.id),
      before: d.rev,
      replace: !!replace,
      offMasterOnly: replace?.offMasterOnly,
      muteOnLoad: !!replace?.mute,
      startAtZero,
      emptyOnly,
      smart,
      soloFader,
    });
  return issue("control", {
    change: {
      side: i,
      op: "select",
      ...(soloFader && { solo_fader: true }),
      id: song.id || blank,
      empty_only: emptyOnly,
      smart_before: smart ? d.rev : undefined,
      replace_before: replace?.before,
      off_master_only: replace?.offMasterOnly,
      mute_on_load: !!replace?.mute,
      start_at_zero: startAtZero,
    },
  }).then((accepted) => (accepted ? song.id : undefined));
}

function loadShared(
  owner: NonNullable<ReturnType<typeof sharedOrigin>>["owner"],
  { song, i, replace }: LoadRequest,
) {
  const id = borrowedCopy(song)?.file ?? song.id;
  return sharedLoad(owner, id, i, replace).then(() => id);
}

/** Resolves to the file for the deck. None if the load was refused or replaced,
 *  or still waits for the DJ. */
export function load(
  i: Side,
  song: Song,
  s: Snapshot,
  emptyOnly = false,
  smart = false,
  replace?: LoadReplacement,
  startAtZero = false,
  confirmed?: (id?: string | null) => void,
  soloFader = false,
): Promise<string | null | undefined> {
  const refused = song.unavailable || offline(song.id);
  if (refused) return Promise.reject(new Error(refused));
  const d = (s.plan || s.view.board).decks[i];

  const blocked = loadRefusal(d, s, smart, replace);
  if (blocked) return Promise.reject(new Error(blocked));
  const request = {
    i,
    song,
    d,
    emptyOnly,
    smart,
    replace,
    startAtZero,
    soloFader,
  };
  return requestTrack(request, s, confirmed);
}

function requestTrack(
  request: LoadRequest,
  s: Snapshot,
  confirmed?: (id?: string | null) => void,
) {
  const { i, song, d, emptyOnly, smart, replace, startAtZero } = request;
  const shared = sharedOrigin(song);

  if (shared) return loadShared(shared.owner, request);
  const elsewhere = isComputer(song.id);
  if (asksFirst(song, s)) {
    window.dispatchEvent(
      new CustomEvent("share-edit", {
        detail: {
          i,
          song,
          invite: s.room!.invite,
          before: d.rev,
          replace,
          startAtZero,
          emptyOnly,
          smart,
          confirmed,
          epoch: rowSource(song.id) ? sourceEpoch(song.id) : undefined,
        },
      }),
    );
    return Promise.resolve(undefined);
  }
  if (elsewhere)
    return computerLoad(song, {
      side: i,
      before: d.rev,
      emptyOnly,
      smart,
      replace: !!replace,
      offMasterOnly: replace?.offMasterOnly,
      muteOnLoad: !!replace?.mute,
      soloFader: request.soloFader,
    });

  return loadLocal(request);
}
