// What someone sees who opened a room link to listen: the music, their
// volume, reactions and a request to play. The whole desk is one button away.
import { useCallback, useRef, useLayoutEffect } from "react";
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
import { ListenerActions, Reactions } from "./audience";
import { Icon } from "./icons";
import { ListenWaves } from "./listen-waves";
import { current } from "./motion";
import { atScreen } from "./transport-view";
import { binsFor } from "./waves";
import { Logo } from "./widgets";
import "./listen-desk.css";

const gone: Partial<Record<string, string>> = {
  expired: "This room has ended. Thanks for listening!",
  removed: "The host removed you from this room.",
  full: "This room is full. Try again later.",
};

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
  const before = useRef(1);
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
  const song = useCallback(
    (id: string) => latest.current.songs.find((x) => x?.id === id),
    [],
  );
  const group = s.room?.group;
  const host = group?.people.find((p) => p.access === "owner");
  const volume = Math.sqrt(s.audio.local.speakers);
  const change = (value: number) =>
    void issue("speakers", { value: value ** 2 }, "speakers");
  const ended = group?.ended;
  const online = !!group && !!s.room?.online;
  const leave = () =>
    void send("offline", { endShared: true })
      .then(() => location.assign("/"))
      .catch(complain);
  return (
    <main className="listenPage">
      <header>
        <span className="listenBrand">
          <Logo /> Selecta
        </span>
        <button data-id="leave-listening" onClick={leave}>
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
          <div className="listenVolume">
            <button
              aria-label={volume ? "Mute" : "Unmute"}
              onClick={() => {
                if (volume) before.current = volume;
                change(volume ? 0 : before.current);
              }}
            >
              <Icon name={volume ? "speaker" : "speakerOff"} size={19} />
            </button>
            <input
              type="range"
              aria-label="Volume"
              aria-valuetext={Math.round(volume * 100) + "%"}
              min={0}
              max={100}
              value={Math.round(volume * 100)}
              onChange={(e) => change(e.currentTarget.valueAsNumber / 100)}
            />
          </div>
        </div>
        {ended ? (
          <div className="listenEnded" role="status">
            <p>{gone[ended] ?? group.phase}</p>
            <button data-id="find-room" onClick={leave}>
              Find another room
            </button>
          </div>
        ) : (
          <>
            <div className="listenLane">
              <ListenWaves read={read} song={song} picture={binsFor} />
              <Reactions />
            </div>
            <div className="listenMore">
              <button data-id="dj-view" onClick={showDecks}>
                Show DJ view
              </button>
            </div>
          </>
        )}
      </section>
      <ListenerActions />
    </main>
  );
}
