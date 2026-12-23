import { useRef } from "react";
import type { DeckView } from "./room";
import { trackTitle, type RadioFrame } from "./radio";

const glyphs = {
  exit: (
    <>
      <path d="M10 4H4v16h6M8 12h13m-5-5 5 5-5 5" />
    </>
  ),
  phones: (
    <>
      <path d="M3 16v-4a9 9 0 0 1 18 0v4M6 13H3v6a2 2 0 0 0 2 2h2v-8h-1m12 0h3v6a2 2 0 0 1-2 2h-2v-8h1" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="7" r="3.5" />
      <path d="M2 20v-2a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v2M16 4a3.5 3.5 0 0 1 0 7m2 3q4 1 4 6" />
    </>
  ),
  speaker: (
    <>
      <path d="M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12" />
    </>
  ),
  muted: (
    <>
      <path d="M3 9h4l5-5v16l-5-5H3zM17 10l5 5m0-5-5 5" />
    </>
  ),
  decks: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="3" />
      <circle cx="7" cy="12" r="2.5" />
      <circle cx="17" cy="12" r="2.5" />
      <path d="M12 8v8" />
    </>
  ),
  windows: (
    <>
      <path
        fill="currentColor"
        stroke="none"
        d="M2 4.6l8-1.1v7.6H2zm9.5-1.3L22 1.8v9.3H11.5zM2 12.6h8v7.9L2 19.4zm9.5 0H22v9.6l-10.5-1.5z"
      />
    </>
  ),
  arrow: (
    <>
      <path d="M5 19 19 5M6 5h13v13" />
    </>
  ),
  download: (
    <>
      <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
    </>
  ),
};

export function RadioIcon({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg aria-hidden="true" className="radioIcon" viewBox="0 0 24 24">
      {glyphs[name]}
    </svg>
  );
}

export function PeakHistory({ history }: { history: number[] }) {
  const path = history
    .map((peak, i) => {
      const h = Math.round(peak * 70);
      return (
        "M" +
        ((100 - history.length + i) * 4 + 2) +
        " " +
        (75 - h) +
        "v" +
        2 * h
      );
    })
    .join("");
  return (
    <svg
      viewBox="0 0 400 150"
      preserveAspectRatio="none"
      className="radioScope"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="signalTint">
          <stop stopColor="#906fff" />
          <stop offset=".54" stopColor="#61a9fd" />
          <stop offset="1" stopColor="#6bf6da" />
        </linearGradient>
      </defs>
      <path
        d={path}
        strokeWidth="2.5"
        stroke="url(#signalTint)"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function RadioVolume({
  volume,
  change,
}: {
  volume: number;
  change: (value: number) => void;
}) {
  const remembered = useRef(0.5);
  function adjust(value: number) {
    if (value > 0) remembered.current = value;
    change(value);
  }
  const percent = Math.round(volume * 100) + "%";
  return (
    <div className="volume controls">
      <button
        className="speaker"
        aria-label={volume ? "Mute" : "Unmute"}
        onClick={() => adjust(volume ? 0 : remembered.current)}
      >
        <RadioIcon name={volume ? "speaker" : "muted"} />
      </button>
      <input
        type="range"
        aria-label="Volume"
        aria-valuetext={percent}
        min={0}
        max={1}
        step={0.01}
        value={volume}
        ref={(el) => {
          el?.style.setProperty("--pct", percent);
        }}
        onChange={(e) => adjust(+e.target.value)}
      />
      <span className="percent" aria-hidden="true">
        {percent}
      </span>
    </div>
  );
}

export function Tracks({
  decks,
  frame,
}: {
  decks: DeckView[];
  frame?: RadioFrame;
}) {
  return (
    <ul className="tracklist decks" aria-label="Tracks on deck">
      {!decks.some((d) => d.title) && (
        <li className="quiet">No tracks loaded yet.</li>
      )}
      {decks.map((d, i) => {
        if (!d.title) return null;
        const channel = frame?.channels[i];
        const label = channel?.label ?? "Waiting";
        const letter = String.fromCharCode(65 + i);
        return (
          <li
            key={i}
            data-index={i}
            className={label === "In mix" ? "deck active live" : "deck"}
          >
            <span className="letter" aria-label={"Deck " + letter}>
              {letter}
            </span>
            <div className="song">
              <strong>{trackTitle(d.title, d.artist)}</strong>
              <div className="by">
                {d.artist && <span>{d.artist}</span>}
                {d.dj && <span>{d.dj}</span>}
              </div>
            </div>
            <div className="status">
              <span className="channelState">
                <i />
                {label}
              </span>
              <span className="signal" aria-hidden="true">
                {Array.from({ length: 17 }, (_, j) => (
                  <i
                    key={j}
                    className={j < (channel?.bars ?? 0) ? "on" : undefined}
                  />
                ))}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
