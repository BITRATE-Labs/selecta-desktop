// What someone sees who opened a room link to listen: the music, their
// volume, reactions and a request to play. The whole desk is one button away.
import { displayed } from "./display-credits";
import { useCallback, useRef, useLayoutEffect, useState } from "react";
import {
  channelLevel,
  complain,
  issue,
  roleName,
  send,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { labelled, meterBars } from "./heard";
import { ListenerActions, ListenerControls } from "./audience";
import { ListenerVolume } from "./listener-volume";
import { Icon } from "./icons";
import { ListenWaves } from "./listen-waves";
import { DjTiles } from "./dj-tiles";
import { roomDjs } from "./stage-djs";
import { showVrdexPictures } from "./vrdex-data";
import { current } from "./motion";
import { atScreen } from "./transport-view";
import { watchBins } from "./waves";
import { Logo } from "./widgets";
import "./listen-desk.css";

const gone: Partial<Record<string, string>> = {
  expired: "This room has ended. Thanks for listening!",
  removed: "The host removed you from this room.",
  full: "This room is full. Try again later.",
};

export const leaveRoom = () =>
  void send("offline", { endShared: true })
    .then(() => location.assign("/"))
    .catch(complain);

let level = 1;
/** A listener's own volume. It holds between the decks and the player. */
export function useListenerVolume() {
  const [volume, setVolume] = useState(level);
  useLayoutEffect(() => {
    const listen = (value: number | null) =>
      void issue("speakers", { listener: true, value }, "speakers");
    listen(level);
    return () => listen(null);
  }, []);
  const change = (value: number) => {
    setVolume((level = value));
    void issue("speakers", { value, listener: true }, "speakers");
  };
  return [volume, change] as const;
}

export function ListenDesk({
  s,
  songs,
  showDecks,
}: {
  s: Snapshot;
  songs: (Song | undefined)[];
  showDecks: () => void;
}) {
  const latest = useRef({ s, songs });
  useLayoutEffect(() => {
    latest.current = { s, songs };
  });
  const [volume, change] = useListenerVolume();
  const read = useCallback((t: number) => {
    const { room, view } = latest.current.s;
    const frame = current();
    if (!frame || !room?.group || !room.online || t - frame.when > 600) return;
    return {
      master: frame.levels.master,
      decks: frame.decks.map((h, i) => {
        const d = view.board.decks[i];
        const same = d?.id === h.id && d.rev === h.rev;
        const length = same ? d.length : 0;
        const wave = { side: i, id: h.id, rev: h.rev, length, pos: h.pos };
        return {
          // Empty decks carry an ID of zeros.
          id: length ? h.id : "",
          playing: h.speed !== 0,
          level: channelLevel(frame.levels, i as Side),
          length,
          pos: atScreen(frame, { ...wave, fixed: false }, t),
        };
      }),
    };
  }, []);
  const song = useCallback((id: string) => {
    const track = latest.current.songs.find((x) => x?.id === id);
    return track && displayed(track);
  }, []);
  const group = s.room?.group;
  const host = group?.people.find((p) => p.access === "owner");
  const ended = group?.ended;
  const online = !!group && !!s.room?.online;
  return (
    <main className="listenPage">
      <header>
        <span className="listenBrand">
          <Logo /> Selecta
        </span>
        <button data-id="leave-listening" onClick={leaveRoom}>
          <Icon name="leave" size={16} /> Leave
        </button>
      </header>
      <section className="listenCard">
        <div className="listenHero">
          <p className={online ? "on" : ""}>
            <i />
            {ended
              ? "Not playing"
              : online
                ? "Live"
                : group
                  ? "Reconnecting"
                  : "Joining"}
          </p>
          <h1 dir="auto">
            {group?.settings?.listing ||
              (host && roleName(host.role, group)) ||
              "Live room"}
          </h1>
          <ListenerVolume
            volume={volume}
            change={change}
            className="listenVolume"
            speaker={
              <Icon name={volume ? "speaker" : "speakerOff"} size={19} />
            }
          />
        </div>
        {ended ? (
          <div className="listenEnded" role="status">
            <p>{gone[ended] ?? group.phase}</p>
            <button data-id="find-room" onClick={leaveRoom}>
              Find another room
            </button>
          </div>
        ) : (
          <>
            <DjTiles djs={roomDjs(group?.people ?? [], showVrdexPictures())} />
            <ListenWaves read={read} song={song} watch={watchBins} />
            <ListenerControls
              showDecks={showDecks}
              tracks={() =>
                s.view.board.decks.map((deck, i) => {
                  if (!deck.length) return null;
                  const bars = deck.playing
                    ? meterBars(channelLevel(s.view.levels, i as Side))
                    : 0;
                  const song = songs[i];
                  return {
                    ...labelled(
                      song?.id === deck.id ? displayed(song) : undefined,
                    ),
                    id: deck.id,
                    rev: deck.rev,
                    dj: deck.owner ? roleName(deck.owner, group) : undefined,
                    playing: deck.playing,
                    audible: bars > 0,
                    bars,
                  };
                })
              }
            />
          </>
        )}
      </section>
      <ListenerActions />
    </main>
  );
}
