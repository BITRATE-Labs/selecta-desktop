import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { Empty } from "./empty";
import { DeckReact, ReactionPicker, type ReactTo } from "./reaction-picker";
import "./listener-panel.css";

export type ListenerTrack = {
  id: string;
  rev: number;
  title: string;
  artist: string;
  dj?: string | null;
  playing: boolean;
  audible: boolean;
  bars: number;
};

// The radio and the in-app player use the same disclosure. Don't paint the
// extra meters or build the deck list until the listener asks for it.
export function ListenerPanel({
  initiallyOpen = false,
  reactions,
  react,
  deckReactions,
  tracks,
  children,
}: {
  initiallyOpen?: boolean;
  reactions: ReactNode;
  react?: ReactTo;
  deckReactions?: boolean;
  tracks: () => (ListenerTrack | null)[];
  children?: ReactNode;
}) {
  const id = useId();
  const [open, expand] = useState(initiallyOpen);
  return (
    <>
      <div className="listenerTools">
        <button
          type="button"
          data-id="track-details"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => expand(!open)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 5 7 7-7 7" />
          </svg>
          Track details
        </button>
        {reactions}
        {react && <ReactionPicker send={react} />}
      </div>
      <div id={id} className="listenerDetails" hidden={!open}>
        {open && (
          <>
            <Tracks
              decks={tracks()}
              react={deckReactions ? react : undefined}
            />
            {children}
          </>
        )}
      </div>
    </>
  );
}

function Tracks({
  decks,
  react,
}: {
  decks: (ListenerTrack | null)[];
  react?: ReactTo;
}) {
  return (
    <ul aria-label="Tracks on deck">
      {!decks.some(Boolean) && (
        <li>
          <Empty small icon="disc" name="No tracks loaded" />
        </li>
      )}
      {decks.map(
        (d, i) =>
          d && (
            <li key={i} data-index={i}>
              <span className="listenerNumber" aria-label={"Deck " + (i + 1)}>
                {i + 1}
              </span>
              <div className="listenerSong">
                <strong dir="auto">{d.title}</strong>
                {d.artist && <bdi>{d.artist}</bdi>}
              </div>
              {d.dj && <bdi className="listenerDj">{d.dj}</bdi>}
              <span
                className="listenerSignal"
                data-live={d.audible || undefined}
                style={{ "--level": d.bars / 17 } as CSSProperties}
              >
                {d.audible
                  ? "On air"
                  : d.playing
                    ? "Playing · No signal"
                    : "Paused"}
              </span>
              {react && <DeckReact side={i} deck={d} send={react} />}
            </li>
          ),
      )}
    </ul>
  );
}
