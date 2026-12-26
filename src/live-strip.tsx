// The controller is out of the mix behind MIDI Learn, a control check, a
// measured turn and Diagnostics. The music is not, so it stays in reach here.
import { useEffect, useState } from "react";
import {
  act,
  clock,
  cssSide,
  issue,
  letter,
  sides,
  slide,
  type Side,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { sharedControl } from "./room-control";
import { call, setMuted, talk, useVoice } from "./voice-store";
import "./live-strip.css";

export type TitleOf = (id: string) => string | undefined;

function LiveDeck({ s, i, title }: { s: Snapshot; i: Side; title: TitleOf }) {
  const d = s.view.board.decks[i];
  // The desk answers a moment after the key or the mouse.
  const [draft, move] = useState<number>();
  useEffect(() => {
    if (draft === undefined) return;
    const timer = window.setTimeout(() => move(undefined), 500);
    return () => window.clearTimeout(timer);
  }, [draft]);
  const mine =
    !s.room?.group ||
    !d.owner ||
    d.owner === s.room.role ||
    sharedControl(s.room);
  const name = title(d.id) ?? "Deck " + letter(i);
  return (
    <div className="liveDeck" data-id={"live-" + i}>
      <button
        data-id={"live-play-" + i}
        aria-label={(d.playing ? "Pause " : "Play ") + "deck " + letter(i)}
        disabled={!mine}
        onClick={() => void act(i, d, d.playing ? "pause" : "play")}
      >
        <Icon name={d.playing ? "pause" : "play"} size={14} fill />
      </button>
      <b className={"liveNumber " + cssSide(i)}>{letter(i)}</b>
      <span data-hint-clip>{name}</span>
      <time>−{clock(d.length - d.pos)}</time>
      <input
        type="range"
        min={0}
        max={1}
        step={0.02}
        data-id={"live-fader-" + i}
        aria-label={"Volume of deck " + letter(i)}
        disabled={!mine}
        value={draft ?? d.fader}
        onChange={(e) => {
          const value = +e.currentTarget.value;
          move(value);
          slide(i, d, "fader", value);
        }}
      />
    </div>
  );
}

/** `children` says what the controller does meanwhile, in one sentence. */
export function LiveStrip({
  s,
  title,
  children,
}: {
  s: Snapshot;
  title: TitleOf;
  children: string;
}) {
  useVoice();
  // The footer's warning and the voice buttons are covered too.
  const trouble = s.review ? undefined : s.health?.[0];
  const { decks, sampler } = s.view.board;
  const on = !s.review && (decks.some((d) => d.playing) || !!sampler?.mask);
  // Keep the decks here after a pause, so the same button starts them again.
  const [heard, hear] = useState(on);
  if (on && !heard) hear(true);
  return (
    <section
      className="liveStrip"
      data-id="live-strip"
      aria-label="Now playing"
    >
      <p role="status">
        {children}
        {on && " The music keeps playing."}
      </p>
      {trouble && (
        <p
          className={
            "liveTrouble trouble" + (trouble.serious ? " serious" : "")
          }
          role={trouble.serious ? "alert" : "status"}
          data-id="live-trouble"
        >
          <Icon name={trouble.serious ? "stopSign" : "warning"} size={14} />
          <b>{trouble.text}.</b> {trouble.do}.
        </p>
      )}
      {heard &&
        !s.review &&
        sides
          .filter((i) => decks[i]?.length)
          .map((i) => <LiveDeck key={i} s={s} i={i} title={title} />)}
      {!s.review && s.audio.local.mic > 0 && (
        <button
          className="micOpen"
          data-id="live-mute-mic"
          onClick={() =>
            void issue("local_audio", { side: 0, name: "mic", value: 0 })
          }
        >
          <Icon name="vocal" size={14} />
          Mute microphone
        </button>
      )}
      {call && !talk.silent && (
        <button
          className="micOpen"
          data-id="live-mute-voice"
          data-voice-self
          onClick={() => void setMuted(true)}
        >
          <Icon name="vocal" size={14} />
          Mute voice chat
        </button>
      )}
      {!s.review && !!sampler?.mask && (
        <button
          data-id="live-stop-pads"
          onClick={() => void act(0, decks[0], "sample", 0)}
        >
          Stop pads
        </button>
      )}
    </section>
  );
}
