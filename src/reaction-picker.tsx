import {
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  reactionKinds,
  reactionNames,
  type DeckTarget,
  type ReactionKind,
} from "./shell-rules";
import { useRoomPopover } from "./use-room-popover";
import "./reaction-picker.css";

export type ReactTo = (kind: ReactionKind, deck?: DeckTarget) => void;

// The small player has no desktop theme. Use its track colors there.
const tones = ["#72dfef", "#ff9c6d", "#be9fff", "#70e7ad"];
export function deckTone(side: number) {
  const varName = "--" + "abcdefgh"[side];
  return {
    "--tone": "var(" + varName + ", " + tones[side % 4] + ")",
    "--tone-label": "var(" + varName + "-label, var(--tone))",
    "--tone-ink": "var(" + varName + "-ink, #0a171a)",
  } as CSSProperties;
}

function Smiley({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9v1m6-1v1m-7 4q4 5 8 0" />
    </svg>
  );
}

/** One click sends. The names are for screen readers and hints. */
export function ReactionBar({
  label,
  send,
}: {
  label: string;
  send: (kind: ReactionKind) => void;
}) {
  return (
    <div className="reactionBar" role="group" aria-label={label}>
      {(Object.keys(reactionKinds) as ReactionKind[]).map((kind) => (
        <button
          key={kind}
          type="button"
          data-id={"react-" + kind}
          aria-label={reactionNames[kind]}
          data-hint={reactionNames[kind]}
          onClick={() => send(kind)}
        >
          {reactionKinds[kind]}
        </button>
      ))}
    </div>
  );
}

/** Beside each deck in the listener player. The room takes a reaction only
 * while that track plays. */
export function DeckReact({
  side,
  deck: { id, rev, playing },
  send,
}: {
  side: number;
  deck: { id: string; rev: number; playing: boolean };
  send: ReactTo;
}) {
  const menu = useId();
  const { trigger, panel } = useRoomPopover("below");
  const [open, setOpen] = useState(false);
  // Never send to a track that took the place of the one picked.
  useEffect(() => {
    const box = panel.current;
    return () => box?.hidePopover();
  }, [id, rev, playing, panel]);
  const label = "React to deck " + (side + 1);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="deckReact"
        aria-label={label}
        aria-expanded={open}
        data-hint={label}
        data-id={"react-deck-" + side}
        disabled={!playing}
        popoverTarget={menu}
      >
        <Smiley size={17} />
      </button>
      {createPortal(
        <div
          id={menu}
          popover="auto"
          ref={panel}
          className="listenerPicker"
          onToggle={(e) => setOpen(e.newState === "open")}
        >
          {open && (
            <ReactionBar
              label={label}
              send={(kind) => {
                panel.current?.hidePopover();
                send(kind, { side, id, rev });
              }}
            />
          )}
        </div>,
        document.body,
      )}
    </>
  );
}

export function ReactionPicker({
  desk,
  send,
  annotate,
  ping,
  draw,
  tools,
  chat,
  reading,
  incoming,
}: {
  desk?: boolean;
  send?: ReactTo;
  annotate?: () => void;
  ping?: () => void;
  draw?: () => void;
  tools?: (close: () => void) => ReactNode;
  chat?: (open: boolean, unread: boolean, close: () => void) => ReactNode;
  reading?: boolean;
  incoming?: number;
}) {
  const generated = useId();
  const id = desk ? "room-reactions" : generated;
  const { trigger, panel } = useRoomPopover(desk ? "below" : "above");
  const [open, setOpen] = useState(false);
  const [seen, read] = useState(0);
  const unread = !open && !reading && incoming && incoming > seen;
  useEffect(() => {
    if (reading && incoming) read(incoming);
  }, [reading, incoming]);
  const close = () => {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  // Docked chat has its own place. What is left here is drawing.
  const rest = reading ? "drawing" : "DJ messages";
  const label = unread
    ? "New DJ message"
    : annotate
      ? send
        ? "Reactions and " + rest
        : rest
      : "React";
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={desk ? "bare reactButton" : "listenerReact"}
        data-unread={unread || undefined}
        aria-label={label}
        aria-controls={id}
        aria-expanded={open}
        data-hint={desk ? label : undefined}
        popoverTarget={id}
        data-id={desk ? "reactions-menu" : "listen-react"}
      >
        <Smiley size={19} />
        {!desk && "React"}
      </button>
      {createPortal(
        <div
          id={id}
          popover="auto"
          ref={panel}
          className="listenerPicker"
          role="group"
          aria-label={label}
          onBeforeToggle={(e) => {
            // A quick reopen can merge the toggle events. Always dismiss
            // a pending clear confirmation on close.
            if (e.target !== e.currentTarget || e.newState !== "closed") return;
            setOpen(false);
            read(incoming ?? 0);
          }}
          onToggle={(e) => {
            if (e.target === e.currentTarget && e.newState === "open")
              setOpen(true);
          }}
          onKeyDown={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
        >
          {chat?.(open, !!unread, close)}
          {open && send && (
            <ReactionBar
              label="React"
              send={(kind) => {
                close();
                send(kind);
              }}
            />
          )}
          {annotate && (
            <div className="djMessages" data-agent-secret>
              <small>DJs only</small>
              <button
                type="button"
                data-id="annotate"
                onClick={() => {
                  close();
                  annotate();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 5Z" />
                  <path d="M7 8h10M7 12h6" />
                </svg>
                Annotate <kbd>Alt + hold</kbd>
              </button>
              {ping && (
                <button
                  type="button"
                  data-id="ping"
                  onClick={() => {
                    close();
                    ping();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="2" />
                    <circle cx="12" cy="12" r="6" />
                    <circle cx="12" cy="12" r="10" />
                  </svg>
                  Ping <kbd>Alt + click</kbd>
                </button>
              )}
              {draw && (
                <button
                  type="button"
                  data-id="draw"
                  onClick={() => {
                    close();
                    draw();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 20l4-1 13-13-3-3L4 16l-1 4ZM14 6l3 3M10 20h11" />
                  </svg>
                  Draw <kbd>Alt + drag</kbd>
                </button>
              )}
              {open && tools?.(close)}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
