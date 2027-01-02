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
import {
  followOffer,
  isFavorite,
  markPoints,
  mixId,
  offerHold,
  offerStands,
  withFavorite,
  type Offer,
} from "./favorite-mix";
import { Icon } from "./icons";
import "./mix-context.css";
const storage = "selecta-mix-marks-v1";
const changed = "mix-marks-changed";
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
function store(groups: Group[]) {
  localStorage.setItem(storage, JSON.stringify(groups));
  window.dispatchEvent(new Event(changed));
}
/** False when the mark is gone. */
export function changeFavoriteMix(mix: Group, on: boolean) {
  const next = withFavorite(read(), mix, on);
  if (next) store(next);
  return !!next;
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
/** "favorite" is set while a press stars the mix that was just marked. */
export const MarkContext = createContext<{
  press: () => void;
  favorite?: boolean;
}>({ press: () => {} });
export const PlayedContext = createContext<ReadonlySet<string>>(new Set());
export function MarkMix({ playing }: { playing: boolean }) {
  const { press, favorite } = useContext(MarkContext);
  const offered = favorite !== undefined;
  const label = offered ? "Favorite mix" : "Mark mix";
  return (
    <button
      className="bare"
      data-id="mark-mix"
      aria-label={label}
      aria-pressed={favorite}
      data-hint={
        offered
          ? favorite
            ? "Remove from favorites"
            : "Add to favorites"
          : "Mark all playing tracks · ◆ On master · ◇ Off master"
      }
      disabled={!playing && !offered}
      onClick={press}
    >
      <i>{offered ? <Icon name="star" size={14} fill={favorite} /> : "◆"}</i>
      <span className="steadyLabel" data-widest="Favorite mix">
        {label}
      </span>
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
  const [offer, setOffer] = useState<Offer>();
  useEffect(() => {
    const refresh = () => {
      const groups = savedMixes();
      setGroups(groups);
      setOffer((o) => followOffer(o, groups));
    };
    window.addEventListener(changed, refresh);
    const stop = watchTrackStorage(storage, refresh);
    return () => {
      window.removeEventListener(changed, refresh);
      stop?.();
    };
  }, []);
  useEffect(() => {
    if (!offer?.held) return;
    const timer = setTimeout(
      () => setOffer((o) => o && { ...o, held: false }),
      offerHold,
    );
    return () => clearTimeout(timer);
  }, [offer]);
  // Once it went back to Mark mix, the same phrase starts over.
  if (offer && !offerStands(offer, markPoints(board.decks, songs)))
    setOffer(undefined);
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
  const styleKey = JSON.stringify(
    localSong?.tagGroups?.map((t) => t.name) ?? [],
  );
  const styles = useMemo(() => JSON.parse(styleKey) as string[], [styleKey]);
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
  function offerFavorite(mix: Group) {
    setOffer({ mix, points: markPoints(board.decks, songs), held: true });
  }
  function favorite({ mix }: Offer) {
    try {
      if (changeFavoriteMix(mix, !isFavorite(mix)))
        setOffer((o) => o && { ...o, held: true });
      else setOffer(undefined);
    } catch {
      complain("Could not save the mix mark on this device");
    }
  }
  function mark() {
    const line = (i: Side) => external(audio, i);
    const when = Date.now();
    const group: Group = capture(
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
    ).map((p) => ({ ...p, when }));
    if (!group.length) return;
    try {
      const old = read();
      const key = markKey(group);
      const marked = old.find((g) => markKey(g) === key);
      if (marked) {
        offerFavorite(marked);
        complain(mixConfirmation(group, true));
        return;
      }
      store([group, ...old]);
      offerFavorite(group);
      const id = mixId(group);
      offerUndo({
        text: mixConfirmation(group),
        async undo() {
          // Another window may have added a mark since this toast appeared.
          // Match the exact snapshot. markKey ignores position and peak.
          store(read().filter((g) => mixId(g) !== id));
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
              <MarkContext.Provider
                value={
                  offer
                    ? {
                        press: () => favorite(offer),
                        favorite: isFavorite(offer.mix),
                      }
                    : { press: mark }
                }
              >
                {children}
              </MarkContext.Provider>
            </MasterFilterContext.Provider>
          </PlayedContext.Provider>
        </MixContext.Provider>
      </DeckTargets.Provider>
    </PlaylistPlayback.Provider>
  );
}
