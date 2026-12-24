import { useEffect, useRef, useState } from "react";
import { clock, hasInputs, send, type Side, type Snapshot } from "./api";
import { Icon } from "./icons";

let nextPreview = 0;

function stopPreview(token: number) {
  return send("cue_stop", { token }).catch(() => {
    /* Replacing the session already stops its local editor. */
  });
}

export function useMarkerAudition(
  side: Side,
  snapshot: Snapshot,
  bpm: number,
  move: (at: number) => void,
) {
  const {
    audio,
    view: { board },
    record,
    cue_preview: playing,
  } = snapshot;
  const { id, rev } = board.decks[side];
  const { separate } = audio;
  const idle =
    !record &&
    !hasInputs(audio) &&
    !board.sampler?.mask &&
    board.decks.every((d) => !d.playing && !d.jog?.frames);
  const available = audio.running && (separate || idle);
  const request = useRef(0);
  const [selected, select] = useState<{ token: number; frame: number }>();
  const [starting, pending] = useState(false);
  const [error, warn] = useState("");
  useEffect(
    () => () => {
      const token = request.current;
      request.current = 0;
      if (token) void stopPreview(token);
    },
    [id, rev, side],
  );

  async function listen(frame: number, active: boolean) {
    if (starting) return;
    warn("");
    if (active) {
      await stopPreview(request.current);
      return;
    }
    move(frame);
    pending(true);
    const token = ++nextPreview;
    request.current = token;
    try {
      await send("cue_listen", {
        preview: { side, id, rev, at: frame, bpm, token, separate },
      });
      // Closing the list while the command is in flight must leave it
      // silent. An old stop never interrupts another click.
      if (token !== request.current) await stopPreview(token);
      else select({ token, frame });
    } catch (e) {
      if (token === request.current) warn(String(e));
    } finally {
      pending(false);
    }
  }

  function listenButton(frame: number, name: string) {
    const active = selected?.frame === frame && selected.token === playing;
    const label = name + " at " + clock(frame, true);
    return (
      <button
        type="button"
        className="bare cueListen"
        disabled={starting || (!available && !active)}
        aria-pressed={active}
        aria-label={(active ? "Stop preview of " : "Listen to ") + label}
        onClick={() => void listen(frame, active)}
      >
        <Icon name={active ? "stop" : "play"} />
        {active ? "Stop" : "Listen"}
      </button>
    );
  }
  const route = (
    <span>
      {error ? (
        <span className="bad" role="alert">
          {error}
        </span>
      ) : (
        <span>
          <Icon name={separate ? "phones" : "speaker"} />
          {!audio.running
            ? "Open an audio output to listen"
            : separate
              ? "Headphones"
              : idle
                ? "Stereo output"
                : "Use separate headphones to listen during a mix"}
        </span>
      )}
    </span>
  );
  return { listenButton, route };
}
