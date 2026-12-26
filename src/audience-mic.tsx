// The audience mic: pick it, check it in headphones, go on air. Voice chat
// between DJs is separate and never reaches the crowd.
import { useEffect, useRef, useState } from "react";
import { complain, send, type Snapshot } from "./api";
import { LivePanel } from "./audio-routing";
import { Icon } from "./icons";
import { audienceMic, micSolo } from "./mic-rules";
import { useStopFirst } from "./stop-first";

/** Picking one opens it muted. The decks and the outputs play on. */
export function MicDevice({ s }: { s: Snapshot }) {
  const { choice, microphones = [] } = s.audio;
  const { microphone = "" } = choice;
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const blocked = s.room?.role !== "solo" || !!s.review;
  const names = microphones.includes(microphone)
    ? microphones
    : microphone
      ? [microphone, ...microphones]
      : microphones;
  return (
    <>
      <label>
        Microphone · the audience hears this
        <select
          value={microphone}
          data-id="wasapi-mic"
          data-agent-secret
          disabled={busy || blocked}
          onChange={(e) => {
            wait(true);
            warn("");
            send("audio", { choice: { ...choice, microphone: e.target.value } })
              .catch((e) => warn(String(e)))
              .finally(() => wait(false));
          }}
        >
          <option value="">None</option>
          {names.map((name, i) => (
            <option key={i} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {(error || s.audio.mic_error) && (
        <p className="bad" role="alert">
          {error || s.audio.mic_error}
        </p>
      )}
      <small>
        {s.review
          ? "Go back to the decks to choose one."
          : blocked
            ? micSolo
            : microphone
              ? s.audio.local.mic
                ? "You are on air."
                : "Nobody hears it until you go on air."
              : "Pick one to talk to the audience."}
        {microphone &&
          s.record?.[1] &&
          s.recordings?.automatic &&
          " Going on air saves Selecta’s recording so far. The next one is WAV only."}
      </small>
    </>
  );
}

/** The footer's one click on air, and everything else behind the arrow. */
export function AudienceMic({ s, setup }: { s: Snapshot; setup: () => void }) {
  const [prompt, attempt] = useStopFirst(s);
  const [open, show] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const mic = audienceMic(s);
  const error = s.audio.mic_error;
  useEffect(() => {
    if (error) complain(error);
  }, [error]);
  if (!mic) return prompt;
  const { live, blocked, mode } = mic;
  return (
    <>
      <button
        className={live ? "micOpen" : "bare"}
        data-id={live ? "mute-mic" : "enable-mic"}
        // An agent may turn it off, never on.
        data-agent-secret={live ? undefined : true}
        aria-pressed={live}
        aria-disabled={blocked}
        data-hint={mic.hint}
        onClick={(e) => {
          if (blocked) complain(micSolo);
          else if (live || e.isTrusted)
            attempt("use the audience mic", () =>
              send("local_audio", {
                side: 0,
                name: "mic",
                value: live ? 0 : mode,
              }),
            ).catch(complain);
        }}
      >
        <Icon name="vocal" size={14} />
        {mic.label}
      </button>
      {mic.loud && (
        <b className="bad" role="alert">
          Mic in speakers
        </b>
      )}
      <button
        className="bare"
        data-id="mic-options"
        aria-label="Audience mic options"
        data-hint="Audience mic options"
        popoverTarget="audience-mic"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const style = panel.current!.style;
          style.left =
            Math.max(6, Math.min(innerWidth - 386, r.right - 230)) + "px";
          style.bottom = innerHeight - r.top + 6 + "px";
        }}
      >
        <Icon name="down" size={12} />
      </button>
      <div
        id="audience-mic"
        popover="auto"
        ref={panel}
        className="audienceMic"
        role="group"
        aria-label="Audience mic"
        onToggle={(e) => {
          const now = e.newState === "open";
          show(now);
          if (now) send("audio_devices").catch(complain);
        }}
      >
        {open && (
          <>
            {!blocked && <LivePanel s={s} attempt={attempt} />}
            {s.audio.choice.asio ? (
              <button
                onClick={() => {
                  panel.current?.hidePopover();
                  setup();
                }}
              >
                Change it in Audio…
              </button>
            ) : (
              <MicDevice s={s} />
            )}
          </>
        )}
      </div>
      {prompt}
    </>
  );
}
