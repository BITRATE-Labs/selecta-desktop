import type { Song } from "./api";
import {
  recommendPlaylist,
  type PlaylistOptions,
} from "./playlist-recommendations.ts";

export type RankInput = {
  rows: Song[];
  playlist: Song[];
  options: PlaylistOptions;
};
export type Ranking = ReturnType<typeof recommendPlaylist>;
export type RankReply = Omit<Ranking, "rows"> & { order: Uint32Array };

type Packet =
  | { collection: "rows" | "playlist"; songs: Song[]; hidden: string[] }
  | { lookup: "bindings" | "beatport"; ids: [string, string][] }
  | {
      options: Pick<
        PlaylistOptions,
        "groups" | "history" | "keyMode" | "filter"
      >;
    };

// Do not clone a library into the worker. Only its identity and musical
// attributes matter. Notes, analysis, waveform data and cue lists stay here.
import { displayed } from "./display-credits.ts";
function features(song: Song): Song {
  const {
    id,
    fileId,
    recordingId,
    title,
    artist,
    key,
    path,
    marks,
    tagged,
    remote,
    unavailable,
    privateTrack,
    privateList,
    beatport,
    meta,
    energy,
  } = displayed(song);
  return {
    id,
    fileId,
    recordingId,
    title,
    artist,
    key,
    path,
    marks,
    tagged,
    remote: remote || !!song.friendPlay,
    away: song.away ? "away" : undefined,
    unavailable,
    privateTrack: privateTrack || !!song.inheritedLock,
    privateList,
    beatport,
    energy,
    meta: meta && {
      Genre: meta.Genre,
      Mix: meta.Mix,
      Remixer: meta.Remixer,
      BeatportID: meta.BeatportID,
      TotalTime: meta.TotalTime,
      ISRC: meta.ISRC,
    },
  };
}

const batch = 512;
function* lookupPackets({
  bindings,
  beatport,
}: PlaylistOptions): Generator<Packet> {
  let ids: [string, string][] = [];
  for (const key in bindings) {
    ids.push([key, bindings[key].id]);
    if (ids.length === batch) {
      yield { lookup: "bindings", ids };
      ids = [];
    }
  }
  if (ids.length) yield { lookup: "bindings", ids };
  ids = [];
  for (const [key, song] of beatport ?? []) {
    ids.push([key, song.id]);
    if (ids.length === batch) {
      yield { lookup: "beatport", ids };
      ids = [];
    }
  }
  if (ids.length) yield { lookup: "beatport", ids };
}

export function* rankPackets(input: RankInput): Generator<Packet> {
  const { groups, history, keyMode, filter, hidden } = input.options;
  for (const collection of ["playlist", "rows"] as const) {
    const rows = input[collection];
    for (let i = 0; i < rows.length; i += batch) {
      const part = rows.slice(i, i + batch);
      yield {
        collection,
        songs: part.map(features),
        hidden: hidden
          ? part.filter((t) => hidden.has(t)).map((t) => t.id)
          : [],
      };
    }
  }
  yield* lookupPackets(input.options);
  yield {
    options: {
      groups: groups?.map((g) =>
        g.map(({ id, at, offMaster }) => ({ id, at, offMaster })),
      ),
      history,
      keyMode,
      filter,
    },
  };
}

export function rankReceiver() {
  const rows: Song[] = [],
    playlist: Song[] = [];
  const hidden = new Set<string>();
  const bindings: Record<string, { id: string }> = Object.create(null);
  const beatport = new Map<string, { id: string }>();
  return (data: Packet): RankReply | undefined => {
    if ("collection" in data) {
      (data.collection === "rows" ? rows : playlist).push(...data.songs);
      data.hidden.forEach((id) => hidden.add(id));
      return;
    }
    if ("lookup" in data) {
      for (const [key, id] of data.ids) {
        if (data.lookup === "beatport") beatport.set(key, { id });
        else bindings[key] = { id };
      }
      return;
    }
    const { rows: ranked, ...result } = recommendPlaylist(rows, playlist, {
      ...data.options,
      bindings,
      beatport,
      hidden: { has: (s) => hidden.has(s.id) },
    });
    const index = new Map(rows.map((s, i) => [s, i]));
    const order = Uint32Array.from(ranked, (s) => index.get(s)!);
    return { ...result, order };
  };
}

export function restoreRanking(
  rows: Song[],
  { order, ...result }: RankReply,
): Ranking {
  return { ...result, rows: Array.from(order, (i) => rows[i]) };
}
