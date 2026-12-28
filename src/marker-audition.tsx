import { useEffect, useRef, useState } from "react";
import { clock, hasInputs, send, type Side, type Snapshot } from "./api";
import { Icon } from "./icons";

let nextPreview = 0;

function stopPreview(token: number) {
  return send<number | null>("cue_stop", { token }).catch(() => {
    /* Replacing the session already stops its local editor. */
  });
}

function previewRoute(snapshot: Snapshot) {
  const {
    audio,
    view: { board },
  } = snapshot;
  const { separate } = audio;
  const idle =
    !hasInputs(audio) &&
    !board.sampler?.mask &&
    board.decks.every((d) => !d.playing && !d.jog?.frames);
  const solo = !snapshot.room || snapshot.room.role === "solo";
  const available = solo && audio.running && (separate || idle);
  return { idle, solo, separate, available };
}

export function useMarkerAudition(
  side: Side,
  snapshot: Snapshot,
  bpm: number,
  move: (at: number) => void,
  cursor: number,
  file?: Pick<Snapshot["view"]["board"]["decks"][number], "id" | "rev">,
) {
  const {
    audio,
    view: { board },
    cue_preview: playing,
  } = snapshot;
  const { id, rev } = file ?? board.decks[side];
  const { idle, solo, separate, available } = previewRoute(snapshot);
  const request = useRef(0);
  const [selected, select] = useState<{
    token: number;
    frame: number;
    fromCursor: boolean;
  }>();
  const activePreview =
    selected && selected.token === playing ? selected : undefined;
  const position = activePreview?.fromCursor ? snapshot.audition : undefined;
  const control = useRef<HTMLButtonElement>(null);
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

  async function listen(frame: number, active: boolean, fromCursor = false) {
    if (starting) return;
    warn("");
    if (active) {
      const token = request.current;
      pending(true);
      const at = await stopPreview(token);
      if (token === request.current) {
        request.current = 0;
        select(undefined);
        if (fromCursor && at != null) move(at);
      }
      pending(false);
      return;
    }
    move(frame);
    pending(true);
    const token = ++nextPreview;
    request.current = token;
    try {
      await send("cue_listen", {
        ...(file && { library: true }),
        preview: {
          side,
          id,
          rev,
          at: frame,
          bpm,
          token,
          separate,
          from_cursor: fromCursor,
        },
      });
      // Closing the list while the command is in flight must leave it
      // silent. An old stop never interrupts another click.
      if (token !== request.current) await stopPreview(token);
      else select({ token, frame, fromCursor });
    } catch (e) {
      if (token === request.current) warn(String(e));
    } finally {
      pending(false);
    }
  }

  // The dialog opens focused on its Close button. Never let Space activate
  // that button or a live deck, but keep typing and form controls native.
  useEffect(() => {
    const dialog = control.current?.closest("dialog");
    if (!dialog) return;
    function key(event: KeyboardEvent) {
      const target = event.target;
      if (
        (event.code !== "Space" && event.key !== " ") ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !(target instanceof HTMLElement) ||
        target.closest("dialog") !== dialog ||
        target.isContentEditable ||
        target.closest("input, textarea, select, [role=textbox]")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) control.current?.click();
    }
    dialog.addEventListener("keydown", key);
    return () => dialog.removeEventListener("keydown", key);
  }, []);

  const previewButton = (
    <button
      type="button"
      data-id="editor-preview"
      ref={control}
      aria-keyshortcuts="Space"
      aria-pressed={!!activePreview}
      data-hint="Play or pause from the cursor · Space"
      aria-busy={starting}
      disabled={!available && !activePreview}
      onClick={() => void listen(cursor, !!activePreview, true)}
    >
      <Icon name={activePreview ? "pause" : "play"} />
      {activePreview ? "Pause" : "Preview"}
    </button>
  );
  function listenButton(frame: number, name: string) {
    const active = activePreview?.frame === frame && !activePreview.fromCursor;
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
          {!solo
            ? "Preview is available in solo mode"
            : !audio.running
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
  function cancel() {
    const token = request.current;
    if (!token) return;
    request.current = 0;
    select(undefined);
    void stopPreview(token);
  }
  return { listenButton, route, previewButton, position, cancel };
}
