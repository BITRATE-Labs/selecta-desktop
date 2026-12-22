import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { HZ, send, type Deck, type Room, type Song, type Side } from "./api";
import { editsFor, subscribeEdits } from "./anatomy-edits";
import { predictionFrames } from "./buffer-hints";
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
    marks: { cue, drop, grid, bpm, bar_offset, phrase_offset },
  } = deck;
  const edits = useSyncExternalStore(subscribeEdits, () => editsFor(id));
  const progress = room?.group?.decks[side];
  const share =
    !!progress?.available_ranges?.length &&
    progress.id === id &&
    progress.source === room?.role;
  // Only reprioritize the worker when the pending position crosses a stem page.
  const pending = progress?.id === id ? progress.pending_seek?.at : undefined;
  const chunk = pending == null ? undefined : Math.floor(pending / (6 * HZ));
  const last = useRef("");
  const local = song?.remote ? undefined : song;
  const current = useRef(deck);
  useEffect(() => {
    current.current = deck;
  });
  useEffect(() => {
    const positions = predictionFrames(
      current.current,
      local,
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
      share,
      pending: chunk == null ? undefined : chunk * 6 * HZ,
    };
    const key = JSON.stringify([params, room?.invite, room?.reconnects]);
    if (last.current === key) return;
    last.current = key;
    // A busy or older host can skip these optional hints. Playback never waits.
    void send("buffer_hints", params).catch(() => {
      if (last.current === key) last.current = "";
    });
  }, [
    id,
    rev,
    side,
    length,
    local,
    groups,
    ids,
    start,
    chunk,
    share,
    room?.invite,
    room?.reconnects,
    edits,
    cue,
    drop,
    grid,
    bpm,
    bar_offset,
    phrase_offset,
  ]);
  return null;
}
