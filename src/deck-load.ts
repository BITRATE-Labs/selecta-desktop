import { isComputer } from "./computer-rows";
import { computerLoad, offline } from "./computers";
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

export function canLoad(d: Deck, s: Snapshot) {
  return !d.playing && canRequestLoad(d, s);
}
export function canRequestLoad(d: Deck, s: Snapshot) {
  return (
    (!d.playing || (d.length > 0 && !d.offered)) &&
    !d.holding &&
    !d.jog?.touch &&
    !d.jog?.frames &&
    !d.jog?.reverse &&
    (mayUse(d, s) || mayAsk(d, s)) &&
    s.room?.online
  );
}
// Say why, so a refused drop is never silent.
export function loadBlock(d: Deck, s: Snapshot, i: Side) {
  const deck = "Deck " + letter(i);
  return canLoad(d, s)
    ? ""
    : d.holding
      ? deck + " is held on Cue. Release it before loading"
      : d.jog?.touch || d.jog?.frames || d.jog?.reverse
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

type Replacement = { before: number; mute: boolean };

function loadRefusal(
  d: Deck,
  s: Snapshot,
  smart: boolean,
  replace?: Replacement,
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
  replace?: Replacement;
  startMuted: boolean;
  startAtZero: boolean;
  catchFader: boolean;
};

function loadLocal({
  i,
  song,
  d,
  emptyOnly,
  smart,
  replace,
  startMuted,
  startAtZero,
  catchFader,
}: LoadRequest) {
  if (rowSource(song.id))
    return send<string | null>("pick_native", {
      side: i,
      key: song.id,
      epoch: sourceEpoch(song.id),
      before: d.rev,
      replace: !!replace,
      muteOnLoad: replace?.mute || startMuted,
      startAtZero,
      emptyOnly,
      smart,
      catch: catchFader,
    });
  return issue("control", {
    catch: catchFader,
    change: {
      side: i,
      op: "select",
      id: song.id || blank,
      empty_only: emptyOnly,
      smart_before: smart ? d.rev : undefined,
      replace_before: replace?.before,
      mute_on_load: replace?.mute || startMuted,
      start_at_zero: startAtZero,
    },
  }).then((accepted) => (accepted ? song.id : undefined));
}

function loadShared(
  owner: NonNullable<ReturnType<typeof sharedOrigin>>["owner"],
  { song, i, d, replace, catchFader }: LoadRequest,
) {
  if (replace || d.playing)
    return Promise.reject(
      new Error("Pause this deck before loading a shared track"),
    );
  return sharedLoad(owner, song.id, i).then(async () => {
    // A smart double-click closes the stopped deck's fader with its own commit.
    if (catchFader)
      await issue("control", {
        catch: true,
        change: { op: "fader", side: i, value: 0, id: d.id, rev: d.rev },
      });
    return song.id;
  });
}

/** Resolves to the file for the deck. None if the load was refused or replaced,
 *  or still waits for the DJ. */
export function load(
  i: Side,
  song: Song,
  s: Snapshot,
  emptyOnly = false,
  smart = false,
  replace?: Replacement,
  startMuted = false,
  startAtZero = false,
  catchFader = false,
  confirmed?: (id?: string | null) => void,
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
    startMuted,
    startAtZero,
    catchFader,
  };
  return requestTrack(request, s, confirmed);
}

function requestTrack(
  request: LoadRequest,
  s: Snapshot,
  confirmed?: (id?: string | null) => void,
) {
  const {
    i,
    song,
    d,
    emptyOnly,
    smart,
    replace,
    startMuted,
    startAtZero,
    catchFader,
  } = request;
  const shared = sharedOrigin(song);

  if (shared) return loadShared(shared.owner, request);
  const elsewhere = isComputer(song.id);
  if (elsewhere && (replace || d.playing))
    return Promise.reject(
      new Error("Pause this deck before loading a track from another computer"),
    );
  if (asksFirst(song, s)) {
    window.dispatchEvent(
      new CustomEvent("share-edit", {
        detail: {
          i,
          song,
          invite: s.room!.invite,
          before: d.rev,
          replace,
          startMuted,
          startAtZero,
          emptyOnly,
          smart,
          catchFader,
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
      muteOnLoad: startMuted,
      catch: catchFader,
    });

  return loadLocal(request);
}
