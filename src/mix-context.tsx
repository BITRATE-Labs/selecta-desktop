import { localStorage, watchTrackStorage } from "./window-storage.ts";
import { playingOnMaster, type Playing } from "./master-playlist";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  complain,
  offerUndo,
  knownBpm,
  external,
  channelLevel,
  type Levels,
  type Audio,
  type Board,
  type Song,
  type Side,
} from "./api";
import { masterFilters } from "./master-filters";
import { dropPairs } from "./drop-timing";
import { upcomingDrops } from "./discovery";
import { DeckTargets, deckKey, useDeckTargets } from "./recommendation-target";
import { onMaster } from "./silence-rule";
import { takeMixSnapshot } from "./mix-snapshot";
import {
  capture,
  activeTags,
  markKey,
  mixConfirmation,
  type Group,
} from "./mix-marks";
const storage = "selecta-mix-marks-v1";
function read(): Group[] {
  const groups = JSON.parse(localStorage.getItem(storage) ?? "[]");
  if (
    !Array.isArray(groups) ||
    !groups.every(
      (g) =>
        Array.isArray(g) &&
        g.every((p) => p && typeof p.id === "string" && Number.isFinite(p.at)),
    )
  )
    throw Error("Could not read saved mixes");
  return groups;
}
export function savedMixes() {
  try {
    return read();
  } catch {
    return [];
  }
}
export const MasterFilterContext = createContext({ key: "", tempo: "" });
export const PlaylistPlayback = createContext<Playing[]>([]);
export const MixContext = createContext({
  groups: [] as Group[],
  tags: activeTags([], []),
  ids: [] as string[],
  reference: {
    anchors: [] as string[],
    energy: undefined as number | undefined,
    key: "",
    tempo: 0,
    artist: "",
    genre: "",
    styles: [] as string[],
    delays: [] as number[],
    drops: [] as ReturnType<typeof upcomingDrops>,
  },
});
export const MarkContext = createContext<() => void>(() => {});
export const PlayedContext = createContext<ReadonlySet<string>>(new Set());
export function MarkMix({ playing }: { playing: boolean }) {
  const mark = useContext(MarkContext);
  return (
    <button
      className="bare"
      data-id="mark-mix"
      aria-label="Mark mix"
      data-hint="Mark all playing tracks · ◆ On master · ◇ Off master"
      disabled={!playing}
      onClick={mark}
    >
      <i style={{ color: "var(--accent)" }}>◆</i> <span>Mark mix</span>
    </button>
  );
}
function mixSource(board: Board, songs: (Song | undefined)[]) {
  const master = board.tempo_master ?? board.decks.findIndex((d) => d.playing);
  const index = (
    master >= 0 && board.decks[master]?.length
      ? master
      : board.decks.findIndex((d) => d.length)
  ) as Side;
  const d = board.decks[index],
    song = songs[index];
  const key = deckKey(board, index, song);
  const exactTempo = d ? (knownBpm(board, index) ?? 0) : 0;
  return { song, key, exactTempo, index };
}

export function MixProvider({
  board,
  audio,
  levels,
  songs,
  played,
  children,
}: {
  board: Board;
  audio: Audio;
  levels: Levels;
  songs: (Song | undefined)[];
  played: ReadonlySet<string>;
  children: ReactNode;
}) {
  const [groups, setGroups] = useState<Group[]>(savedMixes);
  useEffect(
    () => watchTrackStorage(storage, () => setGroups(savedMixes())),
    [],
  );
  const ids = JSON.stringify(
    board.decks.filter((d) => d.length).map((d) => d.id),
  );
  const playing = JSON.stringify(
    playingOnMaster(board, songs, (i) => external(audio, i)),
  );
  const onAir = useMemo(() => JSON.parse(playing) as Playing[], [playing]);
  const targets = useDeckTargets(board, songs);
  const { song, key, exactTempo, index } = mixSource(board, songs);
  const focus = board.decks[index]?.id;
  const loaded = useMemo(() => JSON.parse(ids) as string[], [ids]);
  const filters = masterFilters(board, songs, exactTempo);
  const { key: masterKey, tempo: masterTempo } = filters;
  const masterValue = useMemo(
    () => ({ key: masterKey, tempo: masterTempo }),
    [masterKey, masterTempo],
  );
  const tempo = Math.round(exactTempo * 2) / 2,
    artist = song?.artist ?? "";
  const localSong = song?.remote ? undefined : song;
  const genre = localSong?.meta?.Genre ?? "";
  const styles = useMemo(
    () => localSong?.tagGroups?.map((t) => t.name) ?? [],
    [localSong?.tagGroups],
  );
  const energy = localSong?.energy;
  const delayKey = useMemo(
    () =>
      JSON.stringify(localSong ? dropPairs(localSong).map((p) => p.beats) : []),
    [localSong],
  );
  const [display, setDisplay] = useState(() => ({
    groups,
    ids,
    tags: activeTags(groups, JSON.parse(ids)),
  }));
  if (display.groups !== groups || display.ids !== ids)
    setDisplay({
      groups,
      ids,
      tags: activeTags(groups, JSON.parse(ids), display.tags),
    });
  // Only rerank when a drop boundary is crossed, never on every playhead tick.
  const dropsKey = JSON.stringify(upcomingDrops(board.decks, songs, index));
  // A load on another deck changes the exclusion list, not the musical
  // reference. Keep the latter stable through those loads.
  const reference = useMemo(() => {
    return {
      anchors: focus ? [focus] : [],
      energy,
      key,
      tempo,
      artist,
      genre,
      styles,
      delays: JSON.parse(delayKey) as number[],
      drops: JSON.parse(dropsKey) as ReturnType<typeof upcomingDrops>,
    };
  }, [focus, key, tempo, artist, genre, styles, energy, delayKey, dropsKey]);
  const value = useMemo(
    () => ({ groups, ids: loaded, tags: display.tags, reference }),
    [groups, loaded, display.tags, reference],
  );
  function save(groups: Group[]) {
    localStorage.setItem(storage, JSON.stringify(groups));
    setGroups(groups);
  }
  function mark() {
    const line = (i: Side) => external(audio, i);
    const group = capture(
      board.decks,
      songs,
      (side) => onMaster(board, side, line),
      (side) => {
        const i = side as Side;
        return takeMixSnapshot(
          board,
          i,
          knownBpm(board, i),
          channelLevel(levels, i),
          line(i),
        );
      },
    );
    if (!group.length) return;
    try {
      const old = read();
      const key = markKey(group);
      if (old.some((g) => markKey(g) === key)) {
        complain(mixConfirmation(group, true));
        return;
      }
      save([group, ...old]);
      const snapshot = JSON.stringify(group);
      offerUndo({
        text: mixConfirmation(group),
        async undo() {
          // Another window may have added a mark since this toast appeared.
          // Match the exact snapshot. markKey ignores position and peak.
          const latest = read();
          const i = latest.findIndex((g) => JSON.stringify(g) === snapshot);
          if (i < 0) setGroups(latest);
          else save(latest.toSpliced(i, 1));
        },
      });
    } catch {
      complain("Could not save the mix mark on this device");
    }
  }
  return (
    <PlaylistPlayback.Provider value={onAir}>
      <DeckTargets.Provider value={targets}>
        <MixContext.Provider value={value}>
          <PlayedContext.Provider value={played}>
            <MasterFilterContext.Provider value={masterValue}>
              <MarkContext.Provider value={mark}>
                {children}
              </MarkContext.Provider>
            </MasterFilterContext.Provider>
          </PlayedContext.Provider>
        </MixContext.Provider>
      </DeckTargets.Provider>
    </PlaylistPlayback.Provider>
  );
}
