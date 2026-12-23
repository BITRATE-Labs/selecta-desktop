import { useEffect, useMemo, useRef, useState } from "react";
import {
  clock,
  roomTrack,
  type Room,
  send,
  hasInputs,
  type Analysis,
  type AutoCue,
  type Snapshot,
  type Deck,
  type Side,
  type Song,
} from "./api";
import { dropBeats, rememberDrops } from "./drop-timing";
import { Icon } from "./icons";
import "./auto-cues.css";
import { cueSnapshot, withRoomCues } from "./room-cues";

type Estimate = {
  analysis: Analysis | null;
  suggestions: AutoCue[];
  onGrid: boolean;
};

// Detection is shared by edit in Rust. Keep cue suggestions on the deck
// whose grid they describe, even when both decks play the same recording.
function useDeckCard(
  side: Side,
  deck: Deck | undefined,
  catalog: Map<string, Song>,
  room?: Room,
) {
  const shared = !!room && room.role !== "solo";
  const card = room?.group?.decks[side];
  const id = deck?.id;
  const song = id && deck?.length ? catalog.get(id) : undefined;
  const rev = deck?.rev;
  const m = deck?.marks;
  const key = deck?.length
    ? [
        id,
        rev,
        shared,
        card?.id === id && card?.cue_source === room?.role,
        m?.bpm,
        m?.grid,
        m?.bar_offset ?? 0,
        m?.phrase_offset ?? 0,
      ].join("/")
    : "";
  const [result, update] = useState<{ key: string; estimate: Estimate }>();
  useEffect(() => {
    if (!key) return;
    let disposed = false;
    void send<Estimate | null>("analysis", { side, id, rev })
      .then((estimate) => {
        if (!disposed && estimate) update({ key, estimate });
      })
      .catch(() => {
        /* Unloaded, in review, or switching sessions. */
      });
    return () => {
      disposed = true;
    };
  }, [side, id, rev, key]);
  useEffect(() => {
    if (song && result?.key === key && !shared)
      rememberDrops(song, result.estimate.suggestions);
  }, [key, result, song, shared]);
  const local = useMemo(() => {
    const base =
      song && !song.unavailable
        ? song
        : deck && card && card.id === id
          ? roomTrack(card, deck)
          : song;
    return base && result?.key === key ? { ...base, ...result.estimate } : base;
  }, [song, result, key, deck, card, id]);
  const supplier =
    card && card.id === id && card.cue_source && card.cue_source === room?.role;
  const outgoing = useMemo(
    () =>
      supplier && song && !song.unavailable && deck?.length
        ? JSON.stringify(
            cueSnapshot(
              result?.key === key ? { ...song, ...result.estimate } : song,
            ),
          )
        : undefined,
    [supplier, song, deck?.length, key, result],
  );
  const received = card?.deck_cues;
  const synced = outgoing === JSON.stringify(received);
  useEffect(() => {
    if (!outgoing || synced || !room?.online) return;
    const publish = () =>
      void send("manage", {
        change: {
          action: "deck_cues",
          side,
          id,
          rev,
          points: JSON.parse(outgoing),
        },
      }).catch(() => {});
    publish();
    const retry = window.setInterval(publish, 5000);
    return () => window.clearInterval(retry);
  }, [outgoing, synced, side, id, rev, room?.online]);
  return local && !supplier && received && card.id === id
    ? withRoomCues(local, received)
    : local;
}

export function useAnalysis(
  snapshot: Snapshot | undefined,
  catalog: Map<string, Song>,
) {
  const decks = snapshot?.review ? undefined : snapshot?.view.board.decks;
  const room = snapshot?.review ? undefined : snapshot?.room;
  return [
    useDeckCard(0, decks?.[0], catalog, room),
    useDeckCard(1, decks?.[1], catalog, room),
    useDeckCard(2, decks?.[2], catalog, room),
    useDeckCard(3, decks?.[3], catalog, room),
    useDeckCard(4, decks?.[4], catalog, room),
    useDeckCard(5, decks?.[5], catalog, room),
    useDeckCard(6, decks?.[6], catalog, room),
    useDeckCard(7, decks?.[7], catalog, room),
  ];
}

const names = {
  intro: "Intro",
  drop: "Drop",
  change: "Phrase",
  break: "Break",
};

let nextPreview = 0;

function stopPreview(token: number) {
  return send("cue_stop", { token }).catch(() => {
    /* Replacing the session already stops its local editor. */
  });
}

export function Suggestions({
  points,
  bpm,
  onGrid,
  side,
  snapshot,
  at,
  move,
  saved,
  busy,
  save,
}: {
  points: AutoCue[];
  bpm: number;
  onGrid: boolean;
  side: Side;
  snapshot: Snapshot;
  at: number;
  move: (frame: number) => void;
  saved: number[];
  busy: boolean;
  save: (frame: number, name: string) => void;
}) {
  const {
    audio,
    view: { board },
    record,
    cue_preview: playing,
  } = snapshot;
  const { id, rev } = board.decks[side];
  const { separate } = audio;
  const idle =
    !record &&
    !hasInputs(audio) &&
    !board.sampler?.mask &&
    board.decks.every((d) => !d.playing && !d.jog?.frames);
  const available = audio.running && (separate || idle);
  const request = useRef(0);
  const [selected, select] = useState<{ token: number; frame: number }>();
  const [starting, pending] = useState(false);
  const [error, warn] = useState("");
  useEffect(
    () => () => {
      const token = request.current;
      request.current = 0;
      if (token) void stopPreview(token);
    },
    [id, rev, side],
  );

  async function listen(frame: number, active: boolean) {
    if (starting) return;
    warn("");
    if (active) {
      await stopPreview(request.current);
      return;
    }
    move(frame);
    pending(true);
    const token = ++nextPreview;
    request.current = token;
    try {
      await send("cue_listen", {
        preview: { side, id, rev, at: frame, bpm, token, separate },
      });
      // Closing the list while the command is in flight must leave it
      // silent. An old stop never interrupts another click.
      if (token !== request.current) await stopPreview(token);
      else select({ token, frame });
    } catch (e) {
      if (token === request.current) warn(String(e));
    } finally {
      pending(false);
    }
  }

  function row(frame: number, name: string, delay?: number) {
    const active = selected?.frame === frame && selected.token === playing;
    const kept = saved.some((pos) => Math.abs(pos - frame) < 2400);
    const label = name + " at " + clock(frame, true);
    return (
      <div
        className="cueEntry editorEntry"
        data-active={frame === at}
        data-type="auto"
        data-frame={frame}
        data-bass={!!delay}
        key={frame}
      >
        <button
          type="button"
          className="bare editorShow"
          aria-label={"Show " + label}
          onClick={() => move(frame)}
        >
          <span className="autoDiamond" aria-hidden="true" />
          <time>{clock(frame, true)}</time>
        </button>
        <button
          type="button"
          className="bare editorName"
          onClick={() => move(frame)}
        >
          <strong>{name}</strong>
          {delay && <small>{delay} beats later</small>}
        </button>
        <button
          type="button"
          className="bare cueListen"
          disabled={starting || (!available && !active)}
          aria-pressed={active}
          aria-label={(active ? "Stop preview of " : "Listen to ") + label}
          onClick={() => void listen(frame, active)}
        >
          <Icon name={active ? "stop" : "play"} />
          {active ? "Stop" : "Listen"}
        </button>
        <button
          type="button"
          className="cueKeep"
          disabled={busy || kept}
          aria-label={(kept ? "Saved " : "Save ") + label + " as a memory cue"}
          onClick={() => save(frame, name)}
        >
          <Icon name={kept ? "check" : "plus"} />
          {kept ? "Saved" : "Save cue"}
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="cueListenRoute">
        <span>{onGrid ? "Deck grid" : "Detected grid"}</span>
        {error ? (
          <span className="bad" role="alert">
            {error}
          </span>
        ) : (
          <span>
            <Icon name={separate ? "phones" : "speaker"} />
            {!audio.running
              ? "Open an audio output to listen"
              : separate
                ? "Headphones"
                : idle
                  ? "Stereo output"
                  : "Use separate headphones to listen during a mix"}
          </span>
        )}
      </div>
      <div className="editorEntries autoList">
        {points.map(({ at: start, bass_at: bass, kind }) => (
          <div className="cuePhrase" key={start}>
            {row(start, bass == null ? names[kind] : "Drop phrase")}
            {bass != null && row(bass, "Bass", dropBeats(start, bass, bpm))}
          </div>
        ))}
      </div>
    </>
  );
}
