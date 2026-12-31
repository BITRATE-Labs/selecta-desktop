import { useEffect, useRef, useState, type RefObject } from "react";
import { clock, hasInputs, send, type Side, type Snapshot } from "./api";
import { editing } from "./app/shortcut";
import { Icon } from "./icons";

/** Keys for the window around this element. A button that turns off or goes
 * away leaves the focus on the page. Windows on top keep their own keys. */
export function useWindowKeys(
  inside: RefObject<HTMLElement | null>,
  press: (e: KeyboardEvent) => void,
) {
  const latest = useRef(press);
  useEffect(() => {
    latest.current = press;
  });
  useEffect(() => {
    const dialog = inside.current?.closest("dialog");
    if (!dialog) return;
    const key = (e: KeyboardEvent) => {
      const at = e.target;
      if (
        !(at instanceof HTMLElement) ||
        e.isComposing ||
        e.defaultPrevented ||
        (at !== document.body && at.closest("dialog") !== dialog) ||
        Array.from(document.querySelectorAll("dialog:modal")).at(-1) !== dialog
      )
        return;
      latest.current(e);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [inside]);
}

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
  return { solo, separate, available };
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
  const { solo, separate, available } = previewRoute(snapshot);
  const request = useRef(0);
  const [selected, select] = useState<{
    token: number;
    frame: number;
    fromCursor: boolean;
  }>();
  const activePreview =
    selected && selected.token === playing ? selected : undefined;
  const heard = activePreview && snapshot.audition;
  const position = activePreview?.fromCursor ? heard : undefined;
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

  useWindowKeys(control, (e) => {
    if (e.key !== " " && e.code !== "Space") return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // No name starts with a space, so an empty one leaves it to the preview.
    const field = e.target as HTMLInputElement;
    if (editing(field) && (field.dataset.id !== "marker-name" || field.value))
      return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) control.current?.click();
  });

  const unavailable = !solo
    ? "Preview is available in solo mode"
    : !audio.running
      ? "Open an audio output to listen"
      : "Use separate headphones to listen during a mix";
  const previewButton = (
    <button
      type="button"
      data-id="editor-preview"
      ref={control}
      aria-keyshortcuts="Space"
      aria-pressed={!!activePreview}
      data-hint={
        available || activePreview
          ? "Play or pause from the line · Space"
          : unavailable
      }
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
    if (!available && !active) return null;
    const label = name + " at " + clock(frame, true);
    return (
      <button
        type="button"
        className="bare cueListen"
        disabled={starting}
        aria-pressed={active}
        aria-label={(active ? "Stop preview of " : "Listen to ") + label}
        data-hint={active ? "Stop" : "Listen"}
        onClick={() => void listen(frame, active)}
      >
        <Icon name={active ? "stop" : "play"} />
      </button>
    );
  }
  const route = error ? (
    <span className="bad" role="alert">
      {error}
    </span>
  ) : (
    available && (
      <span
        className="previewRoute"
        role="img"
        aria-label={separate ? "Headphones" : "Stereo output"}
        data-hint={separate ? "Headphones" : "Stereo output"}
      >
        <Icon name={separate ? "phones" : "speaker"} />
      </span>
    )
  );
  function cancel() {
    const token = request.current;
    if (!token) return;
    request.current = 0;
    select(undefined);
    void stopPreview(token);
  }
  return { listenButton, route, previewButton, position, heard, cancel };
}
