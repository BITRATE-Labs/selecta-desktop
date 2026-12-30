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
  samePlay,
  type DeckTarget,
  type ReactionKind,
} from "./shell-rules";
import { useRoomPopover } from "./use-room-popover";
import "./reaction-picker.css";

type Track = {
  id: string;
  rev: number;
  playing: boolean;
  title: string;
  dj?: string | null;
};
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

export function ReactionPicker({
  desk,
  send,
  tracks,
  annotate,
  draw,
  cut,
  tools,
  chat,
  reading,
  incoming,
}: {
  desk?: boolean;
  send?: ReactTo;
  tracks?: () => (Track | null)[];
  annotate?: () => void;
  draw?: () => void;
  cut?: (deck: DeckTarget) => void;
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
  const unread = !open && !reading && incoming && incoming !== seen;
  useEffect(() => {
    if (reading && incoming) read(incoming);
  }, [reading, incoming]);
  const [target, select] = useState<DeckTarget>();
  const decks = open && tracks ? tracks() : [];
  const chosen = target && decks[target.side];
  const stale = !!target && !samePlay(target, chosen);
  const close = () => {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const label = unread
    ? "New DJ message"
    : annotate
      ? send
        ? "Reactions and DJ messages"
        : "DJ messages"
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
        <svg
          width="19"
          height="19"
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
            // a pending clear confirmation and deck selection on close.
            if (e.target !== e.currentTarget || e.newState !== "closed") return;
            setOpen(false);
            select(undefined);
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
          {(target || decks.some((d) => d?.playing)) && (
            <div className="reactionAim">
              <div role="group" aria-label="Send to">
                <button
                  type="button"
                  data-id="react-room"
                  aria-pressed={!target}
                  onClick={() => select(undefined)}
                >
                  {send ? "Room" : "DJs"}
                </button>
                {decks.map(
                  (d, side) =>
                    d?.playing && (
                      <button
                        type="button"
                        key={side}
                        style={deckTone(side)}
                        data-id={"react-deck-" + side}
                        aria-pressed={!stale && target?.side === side}
                        aria-label={
                          "Deck " +
                          (side + 1) +
                          " · " +
                          [d.title, d.dj].filter(Boolean).join(" · ")
                        }
                        data-hint={[d.title, d.dj].filter(Boolean).join(" · ")}
                        onClick={() => select({ side, id: d.id, rev: d.rev })}
                      >
                        {side + 1}
                      </button>
                    ),
                )}
              </div>
              {target && (
                <div
                  className="reactionTitle"
                  role="status"
                  style={deckTone(target.side)}
                >
                  {stale ? (
                    "Track changed. Pick a deck."
                  ) : (
                    <>
                      <strong dir="auto">
                        {chosen?.title || "Deck " + (target.side + 1)}
                      </strong>
                      {chosen?.dj && <bdi>{chosen.dj}</bdi>}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {send && (
            <div className="reactionSet">
              {(Object.keys(reactionKinds) as ReactionKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  disabled={stale}
                  data-id={"react-" + kind}
                  onClick={() => {
                    close();
                    send(kind, target);
                  }}
                >
                  <span aria-hidden="true">{reactionKinds[kind]}</span>
                  {reactionNames[kind]}
                </button>
              ))}
            </div>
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
                Annotate <kbd>Alt + click</kbd>
              </button>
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
              {cut && target && !stale && (
                <button
                  type="button"
                  data-id="react-cut"
                  data-hint="Tell the other DJs you’ll cut this track. Playback continues."
                  onClick={() => {
                    close();
                    cut(target);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="6" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="m8.2 8.2 12 12M8.2 15.8l12-12" />
                  </svg>
                  I’ll cut deck {target.side + 1}
                </button>
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
