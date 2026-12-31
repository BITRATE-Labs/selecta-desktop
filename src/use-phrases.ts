import { localStorage } from "./window-storage.ts";
import { borrowedSong } from "./friend-client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { automaticGrid, reviews } from "./grid-review";
import { getChoices } from "./control-choices";
import {
  complain,
  HZ,
  incoming,
  send,
  type Room,
  type Analysis,
  type Snapshot,
  type Deck,
  type Side,
  type Song,
  type Library,
  type PhraseOverride,
  type PhraseMarker,
} from "./api";
import { sections } from "./anatomy";
import { cardTrack } from "./enrichment";
import { cues } from "./markers";
import { withMemoryBeats } from "./memory-beats";
import { rememberDrops } from "./drop-timing";
import { cueSnapshot, withRoomCues, roomCuesMatch } from "./room-cues";
import { legacyPhrases, includeLegacyDrop } from "./anatomy-edits";

type Estimate = Pick<
  Song,
  "primary_drop" | "phrase_review" | "damaged_seconds" | "linked_cues"
> & {
  analysis: Analysis | null;
  phrases: PhraseMarker[];
  onGrid: boolean;
};

const migrating = new Map<string, Promise<void>>();
async function migrate(
  side: Side,
  id: string,
  rev: number,
  length: number,
  drop: number,
  bpm: number,
) {
  const key = "selecta-anatomy-v1:" + id;
  let raw;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return;
  }
  if (!raw) return;
  const old = legacyPhrases(raw, length);
  if (!old) return;
  const phrases = includeLegacyDrop(old, drop, (60 * HZ) / bpm);
  await send("cues", {
    side,
    id,
    rev,
    action: "phrases",
    phrases,
    primary_drop: phrases.some(
      (e) => e.replacement?.kind === "drop" && e.replacement.at === drop,
    )
      ? drop
      : null,
  });
  const saved = (await send<Library>("library")).catalog?.local[id]?.phrases;
  const signature = (rows: PhraseOverride[]) =>
    JSON.stringify(
      rows
        .map(({ original: o, replacement: r }) => [
          o?.at,
          o?.kind,
          r?.at,
          r?.kind,
          r?.origin,
          r?.bass_at,
        ])
        .sort(),
    );
  if (!saved || signature(saved) !== signature(phrases))
    throw Error("Couldn’t check saved phrase markers.");
  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
}

function deckSource(
  side: Side,
  deck: Deck | undefined,
  catalog: Map<string, Song>,
  room: Room | undefined,
) {
  const shared = !!room && room.role !== "solo";
  const incomingCard = incoming(room, side);
  const card = incomingCard?.id === deck?.id ? incomingCard : undefined;
  const supplier = !!card?.cue_source && card.cue_source === room?.role;
  const hideLocal = card?.masked && !supplier;
  const song =
    deck?.length && !hideLocal
      ? (catalog.get(deck.id) ?? borrowedSong(deck.id))
      : undefined;
  const remote = shared && !supplier;
  return { song, card, shared, remote, supplier };
}
type Source = ReturnType<typeof deckSource>;

function estimateKey(
  side: Side,
  deck: Deck | undefined,
  room: Room | undefined,
  source: Source,
  phraseInputs: string,
) {
  const { song, shared, remote } = source;
  if (!deck) return "";
  const { id, rev, length, marks: m } = deck;
  return length && !remote && song && !song.unavailable
    ? [
        id,
        rev,
        shared,
        // Once more when a track is whole.
        !room?.arriving?.[side],
        m.bpm,
        m.grid,
        m.drop,
        phraseInputs,
      ].join("/")
    : "";
}

function useEstimate(
  side: Side,
  deck: Deck | undefined,
  room: Room | undefined,
  source: Source,
) {
  const { song, shared } = source;
  const id = deck?.id,
    rev = deck?.rev,
    length = deck?.length;
  const m = deck?.marks;
  const phraseInputs = useMemo(
    () =>
      JSON.stringify([
        song?.mine?.phrases,
        song?.mine?.primary_drop,
        song?.mine?.phrase_anchor,
        // The desk reads only names and positions for its phrase hints.
        cues(song)
          .filter((c) => c.name)
          .map(({ at, name }) => [at, name]),
      ]),
    [song],
  );
  const identity = estimateKey(side, deck, room, source, phraseInputs);
  const [result, update] = useState<{ key: string; estimate: Estimate }>();
  // Analysis takes time. Consult the latest transport and library before
  // adopting a measurement, without re-running analysis on every frame.
  const latest = useRef({ song, deck });
  useLayoutEffect(() => {
    latest.current = { song, deck };
  }, [song, deck]);
  const checked = useRef<string>("");
  const hasOverrides = song?.mine?.phrases != null;
  const drop = m?.drop,
    bpm = m?.bpm;
  useEffect(() => {
    if (!identity || !id || rev == null || !length || !bpm) return;
    let disposed = false;
    async function migrateOnce() {
      const task =
        migrating.get(id!) ??
        migrate(side, id!, rev!, length!, drop ?? 0, bpm!);
      migrating.set(id!, task);
      try {
        await task;
      } catch (e) {
        if (!disposed) complain(e);
      } finally {
        if (migrating.get(id!) === task) migrating.delete(id!);
      }
    }
    async function resolve() {
      if (!hasOverrides) await migrateOnce();
      if (disposed) return;
      const estimate = await send<Estimate | null>("analysis", {
        side,
        id,
        rev,
      });
      if (disposed || !estimate) return;
      const { deck: live, song: file } = latest.current;
      const load = id + "/" + rev;
      if (
        file &&
        live &&
        live.rev === rev &&
        live.id === id &&
        estimate.analysis &&
        checked.current !== load
      ) {
        checked.current = load;
        const choice = automaticGrid({ ...file, ...estimate }, live, HZ);
        if (choice) {
          try {
            // Publish phrases for the final grid only. The new marks trigger
            // another resolution, including for a waiting Live load.
            await send("edit", {
              side,
              id,
              rev,
              ...choice,
              firstAtZero: getChoices().firstAtZero,
            });
            reviews.clear(file.id);
            if (!disposed) {
              // Also cover a clock declining the command after submission.
              await new Promise((resolve) => window.setTimeout(resolve, 400));
            }
          } catch {
            // A deck can start playing or change ownership during analysis.
            // Its original grid and the editor comparison remain usable.
          }
        }
      }
      if (!disposed) update({ key: identity, estimate });
    }
    void resolve().catch(() => {
      /* A deck can unload while resolving. */
    });
    return () => {
      disposed = true;
    };
  }, [side, id, rev, length, bpm, drop, identity, hasOverrides, shared]);
  const estimate = result?.key === identity ? result.estimate : undefined;
  useEffect(() => {
    if (song && estimate?.phrases && !shared)
      rememberDrops(song, estimate.phrases);
  }, [estimate, song, shared]);
  return estimate;
}

function useCardValues(
  deck: Deck | undefined,
  { song, card }: Source,
  estimate?: Estimate,
) {
  const id = deck?.id;
  const fallbackDeck = song && !song.unavailable ? undefined : deck;
  const fallbackCard = fallbackDeck && card?.id === id ? card : undefined;
  const grid = deck?.marks.grid,
    bpm = deck?.marks.bpm,
    length = deck?.length;
  return useMemo(() => {
    const base =
      fallbackDeck && fallbackCard
        ? cardTrack(fallbackCard, fallbackDeck)
        : song;
    const current = base && estimate ? { ...base, ...estimate } : base;
    return current && grid != null && bpm && length
      ? withMemoryBeats(current, { grid, bpm }, length, HZ)
      : current;
  }, [song, estimate, fallbackDeck, fallbackCard, grid, bpm, length]);
}

function useRoomCues(
  side: Side,
  deck: Deck | undefined,
  room: Room | undefined,
  { supplier, card, remote }: Source,
  local: Song | undefined,
  estimate?: Estimate,
) {
  const id = deck?.id,
    rev = deck?.rev,
    length = deck?.length;
  const outgoing = useMemo(
    () =>
      supplier && estimate?.phrases && local && length
        ? JSON.stringify(cueSnapshot(local))
        : undefined,
    [supplier, estimate, local, length],
  );
  const received =
    card?.id === id && (card?.cue_rev == null || card.cue_rev === rev)
      ? card?.deck_cues
      : undefined;
  const synced = !outgoing || roomCuesMatch(outgoing, received);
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
  const timing = deck?.marks;
  const hasGrid = deck?.has_grid;
  const noTempo = deck?.no_tempo;
  return useMemo(
    () =>
      remote && local
        ? withRoomCues(
            local,
            received,
            timing && { marks: timing, has_grid: hasGrid, no_tempo: noTempo },
          )
        : local,
    [remote, local, received, timing, hasGrid, noTempo],
  );
}

function useRecordedPhrases(
  side: Side,
  deck: Deck | undefined,
  current: Song | undefined,
  recording: boolean,
) {
  const id = deck?.id,
    rev = deck?.rev,
    length = deck?.length;
  const drop = deck?.marks.drop,
    bpm = deck?.marks.bpm;
  const snapshot = useMemo(() => {
    if (!current?.phrases || !length || !bpm) return;
    const parts = sections(current.phrases, length, (60 * HZ) / bpm);
    return JSON.stringify({
      side,
      id,
      rev,
      markers: current.phrases,
      memory_beats: current.source?.memoryBeats && [
        ...current.source.memoryBeats,
      ],
      sections: parts.map((s) => s.start),
      drops: parts
        .filter((s) => s.name === "Drop")
        .map((s) => [s.start, s.end]),
      lines: parts.flatMap((s) =>
        s.lines.filter((l) => !l.half).map((l) => l.at),
      ),
      primary:
        current.primary_drop ??
        current.phrases.find((p) => p.kind === "drop" && p.at === drop)?.at ??
        current.phrases.find((p) => p.kind === "drop")?.at ??
        null,
    });
  }, [current, side, id, rev, drop, length, bpm]);
  useEffect(() => {
    if (snapshot)
      void send("record_phrases", JSON.parse(snapshot)).catch(() => {
        /* The deck may have changed. */
      });
  }, [snapshot, recording]);
}

function useDeckCard(
  side: Side,
  deck: Deck | undefined,
  catalog: Map<string, Song>,
  room: Room | undefined,
  recording: boolean,
) {
  const source = deckSource(side, deck, catalog, room);
  const estimate = useEstimate(side, deck, room, source);
  const local = useCardValues(deck, source, estimate);
  const current = useRoomCues(side, deck, room, source, local, estimate);
  useRecordedPhrases(side, deck, current, recording);
  return current;
}
export function useAnalysis(
  snapshot: Snapshot | undefined,
  catalog: Map<string, Song>,
) {
  const decks = !snapshot || snapshot.review ? [] : snapshot.view.board.decks;
  const room = snapshot?.review ? undefined : snapshot?.room;
  const recording = !!snapshot?.record?.[1] && !snapshot.review;
  return [
    useDeckCard(0, decks[0], catalog, room, recording),
    useDeckCard(1, decks[1], catalog, room, recording),
    useDeckCard(2, decks[2], catalog, room, recording),
    useDeckCard(3, decks[3], catalog, room, recording),
    useDeckCard(4, decks[4], catalog, room, recording),
    useDeckCard(5, decks[5], catalog, room, recording),
    useDeckCard(6, decks[6], catalog, room, recording),
    useDeckCard(7, decks[7], catalog, room, recording),
  ];
}
