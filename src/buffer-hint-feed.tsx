import { useContext, useEffect, useRef, useState } from "react";
import {
  HZ,
  incoming,
  mayUse,
  listening,
  send,
  type Deck,
  type Room,
  type Song,
  type Side,
} from "./api";
import { firstDropRange, predictionFrames } from "./buffer-hints";
import { NavigationHints } from "./navigation-hints";
import { HintFeed } from "./hint-feed";
import { MixContext } from "./mix-context";
import { useChoices } from "./control-choices";
import { startChoice } from "./start-choice";

export function BufferHints({
  deck,
  side,
  song,
  room,
}: {
  deck: Deck;
  side: Side;
  song?: Song;
  room?: Room;
}) {
  const { groups, ids } = useContext(MixContext);
  const start = startChoice(useChoices()).start;
  const {
    id,
    rev,
    length,
    marks: { cue, drop, grid, bpm },
  } = deck;
  const progress = incoming(room, side);
  const targets = useContext(NavigationHints);
  const share =
    !!progress?.available_ranges?.length &&
    progress.id === id &&
    progress.source === room?.role;
  // Only reprioritize the worker when the pending position crosses a stem page.
  const pending = progress?.id === id ? progress.pending_seek?.at : undefined;
  const chunk = pending == null ? undefined : Math.floor(pending / (6 * HZ));
  const [feed] = useState(() => new HintFeed());
  const current = useRef(deck);
  useEffect(() => {
    current.current = deck;
  });
  useEffect(() => {
    const positions = predictionFrames(
      current.current,
      song,
      groups,
      ids,
      start,
      HZ,
    );
    const params = {
      side,
      id,
      rev,
      positions,
      first_drop: share ? firstDropRange(current.current, song, HZ) : undefined,
      share,
      pending: chunk == null ? undefined : chunk * 6 * HZ,
    };
    feed.configure(params, room?.invite, room?.reconnects);
  }, [
    id,
    rev,
    side,
    length,
    song,
    groups,
    ids,
    start,
    chunk,
    share,
    room?.invite,
    room?.reconnects,
    cue,
    drop,
    grid,
    bpm,
    deck.has_grid,
    feed,
  ]);
  useEffect(() => {
    // Read the same cached destination as the painted line, after both
    // the guide and the visible button banks have committed their updates.
    feed.sample(
      performance.now(),
      deck,
      HZ,
      targets &&
        room?.online &&
        progress?.id === id &&
        progress.available_ranges?.length &&
        (share || (!listening({ room }) && mayUse(deck, { room }))) &&
        !progress.failed &&
        progress.prepared < progress.pages
        ? { targets, progress }
        : undefined,
      (params) => send("buffer_hints", params),
    );
  });
  return null;
}
