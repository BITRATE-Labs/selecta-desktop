import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { complain, knownBpm, type Board, type Song, type Side } from "./api";
import { masterFilters } from "./master-filters";
import { dropPairs } from "./drop-timing";
import { upcomingDrops } from "./discovery";
import { displayKey, keyboardNotes } from "./music";
import { capture, activeTags, type Group } from "./mix-marks";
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
export const MixContext = createContext({
  groups: [] as Group[],
  tags: activeTags([], []),
  ids: [] as string[],
  playing: [] as string[],
  key: "",
  tempo: 0,
  artist: "",
  genre: "",
  styles: [] as string[],
  delays: [] as number[],
  drops: [] as ReturnType<typeof upcomingDrops>,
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
  const key = song
    ? displayKey(
        song.key,
        true,
        d.key_pad ? keyboardNotes[d.key_pad - 1] : d.key_shift,
      )
    : "";
  const exactTempo = d ? (knownBpm(board, index) ?? 0) : 0;
  return { song, key, exactTempo };
}

export function MixProvider({
  board,
  songs,
  played,
  children,
}: {
  board: Board;
  songs: (Song | undefined)[];
  played: ReadonlySet<string>;
  children: ReactNode;
}) {
  const [groups, setGroups] = useState<Group[]>(savedMixes);
  const ids = JSON.stringify(
    board.decks.filter((d) => d.length).map((d) => d.id),
  );
  const playing = JSON.stringify(
    board.decks.filter((d) => d.length && d.playing).map((d) => d.id),
  );
  const { song, key, exactTempo } = mixSource(board, songs);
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
  const dropsKey = JSON.stringify(upcomingDrops(board.decks, songs));
  const value = useMemo(() => {
    const loaded: string[] = JSON.parse(ids);
    return {
      groups,
      ids: loaded,
      playing: JSON.parse(playing) as string[],
      tags: display.tags,
      key,
      tempo,
      artist,
      genre,
      styles,
      delays: JSON.parse(delayKey) as number[],
      drops: JSON.parse(dropsKey) as ReturnType<typeof upcomingDrops>,
    };
  }, [
    groups,
    ids,
    playing,
    key,
    tempo,
    artist,
    genre,
    styles,
    delayKey,
    dropsKey,
    display.tags,
  ]);
  function mark() {
    const group = capture(board.decks, songs);
    if (!group.length) return;
    try {
      const old = read();
      if (old.some((g) => JSON.stringify(g) === JSON.stringify(group))) {
        complain("Mix already marked");
        return;
      }
      const next = [group, ...old];
      localStorage.setItem(storage, JSON.stringify(next));
      setGroups(next);
      complain(
        group.length === 1
          ? "Phrase marked"
          : "Mix marked · " + group.length + " tracks",
      );
    } catch {
      complain("Could not save the mix mark on this device");
    }
  }
  return (
    <MixContext.Provider value={value}>
      <PlayedContext.Provider value={played}>
        <MasterFilterContext.Provider value={masterValue}>
          <MarkContext.Provider value={mark}>{children}</MarkContext.Provider>
        </MasterFilterContext.Provider>
      </PlayedContext.Provider>
    </MixContext.Provider>
  );
}
