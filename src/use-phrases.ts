import { useEffect, useMemo, useState } from "react";
import {
  complain,
  HZ,
  incoming,
  roomTrack,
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
import { cues } from "./markers";
import { rememberDrops } from "./drop-timing";
import { cueSnapshot, withRoomCues, roomCuesMatch } from "./room-cues";
import { legacyPhrases, includeLegacyDrop } from "./anatomy-edits";

type Estimate = Pick<
  Song,
  "primary_drop" | "phrase_review" | "damaged_seconds"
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

function useDeckCard(
  side: Side,
  deck: Deck | undefined,
  catalog: Map<string, Song>,
  room: Room | undefined,
  recording: boolean,
) {
  const shared = !!room && room.role !== "solo";
  const card = incoming(room, side);
  const id = deck?.id,
    rev = deck?.rev,
    length = deck?.length;
  const song = id && length ? catalog.get(id) : undefined;
  const m = deck?.marks;
  const supplier = !!(
    card &&
    card.id === id &&
    card.cue_source &&
    card.cue_source === room?.role
  );
  const remote = shared && !supplier;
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
  const identity =
    length && !remote && song && !song.unavailable
      ? [
          id,
          rev,
          shared,
          // Once more when a track is whole.
          !room?.arriving?.[side],
          m?.bpm,
          m?.grid,
          m?.drop,
          phraseInputs,
        ].join("/")
      : "";
  const [result, update] = useState<{ key: string; estimate: Estimate }>();
  const hasOverrides = song?.mine?.phrases != null;
  const drop = m?.drop,
    bpm = m?.bpm;
  useEffect(() => {
    if (!identity || !id || rev == null || !length || !bpm) return;
    let disposed = false;
    async function resolve() {
      if (!hasOverrides) {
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
      if (disposed) return;
      const estimate = await send<Estimate | null>("analysis", {
        side,
        id,
        rev,
      });
      if (!disposed && estimate) update({ key: identity, estimate });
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
  const fallbackDeck = song && !song.unavailable ? undefined : deck;
  const fallbackCard = fallbackDeck && card?.id === id ? card : undefined;
  const local = useMemo(() => {
    const base =
      fallbackDeck && fallbackCard
        ? roomTrack(fallbackCard, fallbackDeck)
        : song;
    return base && estimate ? { ...base, ...estimate } : base;
  }, [song, estimate, fallbackDeck, fallbackCard]);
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
  const current = remote && local ? withRoomCues(local, received) : local;
  const snapshot = useMemo(() => {
    if (!current?.phrases || !length || !bpm) return;
    const parts = sections(current.phrases, length, (60 * HZ) / bpm);
    return JSON.stringify({
      side,
      id,
      rev,
      markers: current.phrases,
      sections: parts.map((s) => s.start),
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
  return current;
}
export function useAnalysis(
  snapshot: Snapshot | undefined,
  catalog: Map<string, Song>,
) {
  const decks = snapshot?.review ? undefined : snapshot?.view.board.decks;
  const room = snapshot?.review ? undefined : snapshot?.room;
  const recording = !!snapshot?.record?.[1] && !snapshot.review;
  return [
    useDeckCard(0, decks?.[0], catalog, room, recording),
    useDeckCard(1, decks?.[1], catalog, room, recording),
    useDeckCard(2, decks?.[2], catalog, room, recording),
    useDeckCard(3, decks?.[3], catalog, room, recording),
    useDeckCard(4, decks?.[4], catalog, room, recording),
    useDeckCard(5, decks?.[5], catalog, room, recording),
    useDeckCard(6, decks?.[6], catalog, room, recording),
    useDeckCard(7, decks?.[7], catalog, room, recording),
  ];
}
