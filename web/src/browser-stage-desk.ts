import {
  knownBpm,
  type Deck,
  type Library,
  type Side,
  type Snapshot,
} from "../../src/api";
import { clockFor } from "../../src/stage-live";
import { browserStage } from "../../src/stage-live-adapter";
import { publicListenerRoom } from "../../src/stream-layout";
import { publicCode } from "../../src/room-link";
import { stageDjsNow } from "../../src/dj-board";
import { analyse, music } from "../../src/stage-music";
import { laneCount } from "../../src/stage-lanes";
import { stageTracks, type Packet } from "../../src/stage-tracks";
import {
  anchor,
  type Anchor,
  type Head,
  type Motion,
} from "../../src/transport-view";
import { watchBins } from "../../src/waves";
import { cover } from "./music";
import type { DeskFeed } from "./browser-stage";
import { publicSongs } from "./browser-stage-sources";

type Art = {
  bins?: Uint8Array;
  cover?: HTMLImageElement;
  key: string;
  mayCredit: () => boolean;
  token: string;
  stop: () => void;
};

let nextTrack = 0;
const freshForMs = 180;

// The faster transport feed can already be on the next track. Keep the old
// library entry out of Stage until the board and playhead agree again.
function loadedTrack(deck: Deck, head?: Head) {
  if (!deck.id || !deck.length) return false;
  return !head || (head.id === deck.id && head.rev === deck.rev);
}

function playhead(deck: Deck, head?: Head) {
  return {
    rev: deck.rev,
    pos: head?.pos ?? deck.pos,
    speed: head?.speed ?? 0,
    starts: deck.starts,
    remaining: head?.remaining ?? 0,
    loop_in: deck.loop_in,
    loop_out: deck.loop_out,
  };
}

function listedLayers(listed: string | undefined) {
  const layers = browserStage?.roomLayers;
  return listed && layers
    ? {
        simple: layers.simple?.room === listed ? layers.simple : undefined,
        orbit: layers.orbit?.room === listed ? layers.orbit : undefined,
      }
    : undefined;
}

/** Project the desk's existing transport reports once for every venue and
 * monitor. Only the local artwork cache knows the actual file identifiers. */
export class StageDesk {
  private art = new Map<number, Art>();
  private tracks = stageTracks(false, (token) => {
    for (const art of this.art.values()) if (art.token === token) return art;
  });
  private library?: Library;
  private snapshot?: Snapshot;
  private song = publicSongs();
  private motion?: Motion;
  private frame?: Anchor;
  private lastAt?: number;
  private advanced = -Infinity;

  private track(i: number, id: string, publicTrack: boolean) {
    const old = this.art.get(i);
    const key = id + "/" + publicTrack;
    if (old?.key === key) return old.token;
    old?.stop();
    this.art.delete(i);
    if (!id) return "";
    const art: Art = {
      key,
      token: "track-" + ++nextTrack,
      mayCredit: () => !!this.snapshot && !!this.song(this.snapshot, id),
      stop: watchBins(
        id,
        (bins) => {
          art.bins = bins;
        },
        () => {},
      ),
    };
    this.art.set(i, art);
    if (publicTrack)
      void cover(id, "stage")
        .then(async (url) => {
          if (!url || this.art.get(i) !== art) return;
          const img = new Image();
          img.src = url;
          await img.decode();
          if (this.art.get(i) === art) art.cover = img;
        })
        .catch(() => {});
    return art.token;
  }

  private identity(snapshot: Snapshot, i: number, id: string) {
    const row = id ? this.song(snapshot, id) : undefined;
    return {
      id: this.track(i, id, !!row),
      title: row?.title ?? "",
      artist: row?.artist ?? "",
      dj: row && !snapshot.review ? browserStage?.soloDj : undefined,
      key: row?.key ?? "",
      private: !row,
    };
  }

  private deck(
    snapshot: Snapshot,
    i: number,
    head: Head | undefined,
    peak: number | undefined,
    fresh: boolean,
  ): Packet["decks"][number] {
    const { board } = snapshot.view;
    const d = board.decks[i];
    const loaded = loadedTrack(d, head);
    const bpm = loaded ? (knownBpm(board, i as Side) ?? 0) : 0;
    const active = fresh && loaded;
    return {
      ...this.identity(snapshot, i, loaded ? d.id : ""),
      ...playhead(d, head),
      length: loaded ? d.length : 0,
      bpm,
      beat: bpm && d.marks.bpm > 0 ? 2880000 / d.marks.bpm : 0,
      grid: d.marks.grid,
      drop: d.marks.drop,
      cue: d.marks.cue,
      has_grid: d.has_grid !== false,
      shift: d.key_shift,
      level: active ? (peak ?? 0) : 0,
      playing: active && d.playing,
      fader: d.fader,
      assign: d.assign,
      eq: [d.low, d.mid, d.high],
      parts: d.parts,
    };
  }

  private timing(feed: DeskFeed, view: Snapshot["view"], t: number) {
    const timed = t - feed.motionAt < freshForMs ? feed.motion : undefined;
    const { levels, at } = timed ?? view;
    if (at !== this.lastAt) {
      if (this.lastAt !== undefined && at > this.lastAt)
        this.advanced = timed ? feed.motionAt : feed.snapshotAt;
      this.lastAt = at;
    }
    const fresh = timed?.review !== false && t - this.advanced < freshForMs;
    const peaks = [
      levels.a,
      levels.b,
      levels.c,
      levels.d,
      levels.e,
      levels.f,
      levels.g,
      levels.h,
    ];
    return { timed, at, fresh, peaks, master: fresh ? levels.master : 0 };
  }

  private project(
    timed: Motion | undefined,
    decks: Packet["decks"],
    motionAt: number,
  ) {
    if (timed === this.motion) return;
    this.motion = timed;
    if (!timed) this.frame = undefined;
    else if (
      !this.frame ||
      this.frame.at !== timed.at ||
      timed.seeks !== this.frame.seeks
    )
      this.frame = anchor(this.frame, { ...timed, decks }, motionAt);
  }

  private packet(feed: DeskFeed, t: number): Packet {
    const { snapshot, library } = feed;
    this.snapshot = snapshot;
    if (this.library !== library) {
      this.library = library;
      this.song = publicSongs(library);
    }
    if (!snapshot?.view) return { count: 0, at: 0, master: 0, decks: [] };
    const { board } = snapshot.view;
    for (const i of this.art.keys())
      if (i >= board.decks.length) this.track(i, "", false);
    const { timed, at, fresh, peaks, master } = this.timing(
      feed,
      snapshot.view,
      t,
    );
    const decks = board.decks.map((_, i) =>
      this.deck(snapshot, i, timed?.decks[i], peaks[i], fresh),
    );
    this.project(timed, decks, feed.motionAt);
    return {
      at,
      master,
      cross: board.cross,
      ...(snapshot.review && { review: true }),
      count: decks.length,
      lanes: browserStage?.lanes,
      decks,
    };
  }

  read(feed: DeskFeed, t: number) {
    const packet = this.packet(feed, t);
    const listener = browserStage?.listenerRoom;
    const current =
      feed.snapshot && t - feed.snapshotAt < 500 && !feed.snapshot.review
        ? feed.snapshot
        : undefined;
    const listed = current ? publicListenerRoom(current) : undefined;
    const listenerCode =
      listener && listed === listener ? publicCode(listener) : undefined;
    stageDjsNow(current ? browserStage?.djs : undefined);
    this.tracks.rank(packet, t);
    const deck = this.tracks.deckViews(packet, t, this.frame);
    analyse(music, {
      t,
      count: packet.count,
      view: (i) => deck({ deck: i }),
      master: packet.master ?? 0,
      cross: packet.cross ?? 0.5,
    });
    return {
      t,
      roomLayers: listedLayers(listed),
      lastTrack: this.tracks.lastTrack,
      listenerCode,
      listenerJoin: !!listenerCode && browserStage?.listenerJoin,
      lighting: current ? browserStage?.lighting : undefined,
      deck,
      count: packet.count,
      lanes: laneCount(packet.lanes, packet.decks),
      frame: this.frame,
      clock: clockFor(music, t - this.advanced < freshForMs),
    };
  }

  close() {
    for (const art of this.art.values()) art.stop();
    this.art.clear();
    // Release the last frame's waveform and cover references as well.
    analyse(music, {
      t: performance.now(),
      count: 0,
      view: () => undefined,
      master: 0,
      cross: 0.5,
    });
  }
}
