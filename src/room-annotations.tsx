import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  roleName,
  type Deck,
  type Room,
  type RoomGroup,
  type RoomMessage,
  type RoomPointer,
} from "./api";
import { swatchInk, type Hex } from "./color-value";
import { controlId } from "./room-link";
import { Icon } from "./icons";
import { ChatEmoji } from "./chat-emoji";
import { annotationPlaces, messageAnchor } from "./pointers";
import { onReaction, sendAnnotation } from "./public-rooms";
import {
  djMessage,
  reactionKinds,
  samePlay,
  type DeckTarget,
  type ReactionKind,
} from "./shell-rules";
import { deckTone } from "./reaction-picker";
import { djColor } from "./room-identity";
import { leavingMs, leavingTimes } from "./ink-leaving";
import { Ink } from "./room-drawing";
import { MarkControls } from "./room-mark-controls";
import { StrokeMenu } from "./room-stroke-menu";
import { useSetting } from "./settings-store";
import "./room-annotations.css";

type Places = RoomPointer["places"];
function deckPlaces(side: number): Places {
  return [
    [controlId("deck" + side), 500, 90],
    [controlId("wave" + side), 500, 550],
    [controlId("channel" + side), 500, 150],
    [0, 500, 200 + side * 80],
  ];
}

// Keep the pin at the exact point even when the label has to move to fit.
// Snapshots recreate their arrays every frame. Retain only the short address.
function Pin({
  places,
  children,
  style,
  className,
  drawing,
  plain = drawing !== undefined,
}: {
  places: Places;
  children: ReactNode;
  style?: CSSProperties;
  className: string;
  /** The mark's id. */
  drawing?: number;
  /** Without the box of a message. */
  plain?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const address = JSON.stringify(places);
  useLayoutEffect(() => {
    const root = ref.current!;
    const box = root.querySelector<HTMLElement>(".pinBody");
    const points = JSON.parse(address) as Places;
    let frame = 0;
    let anchor: HTMLElement | undefined;
    const place = () => {
      frame = 0;
      const { x, y, node } = messageAnchor(points);
      if (anchor !== node) {
        if (anchor) resize.unobserve(anchor);
        anchor = node;
        if (node) resize.observe(node);
      }
      root.style.left = x + "px";
      root.style.top = y + "px";
      root.dataset.edge = String(x > innerWidth - 170);
      if (!box) return;
      const w = box.offsetWidth,
        h = box.offsetHeight;
      const left = Math.max(6, Math.min(innerWidth - w - 6, x - w / 2));
      let top = y + 12;
      if (root.parentElement?.classList.contains("roomMessages")) {
        // Put the second label on the opposite side when two DJs point
        // to the same button. Reading only older labels avoids oscillation.
        const earlier: DOMRect[] = [];
        for (
          let prev = root.previousElementSibling;
          prev;
          prev = prev.previousElementSibling
        ) {
          const other = prev.querySelector(".pinBody")?.getBoundingClientRect();
          if (other && other.right + 3 > left && other.left < left + w + 3)
            earlier.push(other);
        }
        const candidates = [
          top,
          y - h - 12,
          ...earlier.flatMap((r) => [r.bottom + 4, r.top - h - 4]),
        ];
        top =
          candidates.find(
            (v) =>
              v >= 6 &&
              v + h + 6 <= innerHeight &&
              earlier.every((r) => v + h + 3 <= r.top || v >= r.bottom + 3),
          ) ?? top;
      }
      if (top + h + 6 > innerHeight) top = Math.max(6, y - h - 12);
      box.style.left = left - x + "px";
      box.style.top = top - y + "px";
      box.style.setProperty(
        "--pin-x",
        Math.min(w - 9, Math.max(9, x - left)) + "px",
      );
      box.dataset.above = String(top < y);
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    const scroll = (e: Event) => {
      if (
        e.target === document ||
        (anchor && e.target instanceof Element && e.target.contains(anchor))
      )
        queue();
    };
    const resize = new ResizeObserver(queue);
    if (box) resize.observe(box);
    place();
    window.addEventListener("resize", queue);
    window.addEventListener("scroll", scroll, true);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", queue);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [address]);
  return (
    <div
      ref={ref}
      style={style}
      className={"roomPin " + className}
      data-ink={drawing}
    >
      {plain ? children : <div className="pinBody">{children}</div>}
    </div>
  );
}

export function AnnotationComposer({
  initial,
  canPin,
  close,
}: {
  initial?: Places;
  canPin: boolean;
  close: () => void;
}) {
  const [places, aim] = useState<Places | undefined>(initial);
  const [text, edit] = useState("");
  const [pinned, pin] = useState(false);
  const surface = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    surface.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [places]);
  // Keep the desk hit-testable for elementsFromPoint. The surface intercepts
  // the complete gesture, including release, before the message field opens.
  return createPortal(
    <dialog
      ref={surface}
      open
      aria-modal="true"
      aria-label="Annotate the desk"
      className="annotationComposer"
      data-agent-secret
      onContextMenu={(e) => {
        if (e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target !== e.currentTarget) return;
        const point = annotationPlaces(e.clientX, e.clientY, e.currentTarget);
        if (point) aim(point);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
        if (e.key === "Tab") {
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              "button:enabled,input",
            ),
          ).filter((el) => el.getClientRects().length && el.tabIndex >= 0);
          const i = items.indexOf(document.activeElement as HTMLElement);
          e.preventDefault();
          items[
            (i + (e.shiftKey ? -1 : 1) + items.length) % items.length
          ]?.focus();
        }
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {!places ? (
        <div className="pinPrompt" role="status">
          Click where you want to leave a message
          <button type="button" onClick={close}>
            Cancel <kbd>Esc</kbd>
          </button>
        </div>
      ) : (
        <Pin className="writingPin" places={places}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const value = text.trim();
              if (!value) return;
              void sendAnnotation({
                kind: "note",
                places,
                text: value,
                ...(canPin && pinned && { pinned }),
              });
              close();
            }}
          >
            <div className="pinHeading">
              DJs only <small>{Array.from(text).length}/120</small>
              {canPin && (
                <button
                  type="button"
                  data-id="pin-message"
                  className="bare"
                  data-hint={
                    pinned
                      ? "Let this message fade"
                      : "Keep this message on every DJ’s desk"
                  }
                  aria-label="Pin message"
                  aria-pressed={pinned}
                  onClick={() => pin(!pinned)}
                >
                  <Icon name="pin" size={15} />
                </button>
              )}
              <button
                type="button"
                className="bare"
                aria-label="Cancel message"
                data-hint="Cancel (Esc)"
                onClick={close}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
            <input
              ref={input}
              aria-label="Message for DJs"
              data-id="annotation-text"
              data-agent-secret
              autoComplete="off"
              dir="auto"
              value={text}
              placeholder="Write a message…"
              onChange={(e) => edit(djMessage(e.target.value))}
            />
            <ChatEmoji input={input} edit={edit} />
            <button
              type="submit"
              data-id="annotation-send"
              disabled={!text.trim()}
              className="primary"
            >
              Send
            </button>
          </form>
        </Pin>
      )}
    </dialog>,
    document.body,
  );
}

type Props = { room: Room; decks: Deck[] };
type Cheer = { id: number; deck: DeckTarget; glyph: string; from: string };
function DeckReactions({ decks }: Pick<Props, "decks">) {
  const [cheers, set] = useState<Cheer[]>([]);
  useEffect(() => {
    let serial = 0;
    const timers = new Map<number, number>();
    const stop = onReaction(({ kind, from, deck }) => {
      const glyph = reactionKinds[kind as ReactionKind];
      if (!deck || !glyph) return;
      const id = ++serial;
      set((old) => [
        ...old.filter((c) => c.deck.side !== deck.side),
        { deck, from, glyph, id },
      ]);
      window.clearTimeout(timers.get(deck.side));
      timers.set(
        deck.side,
        window.setTimeout(
          () => set((old) => old.filter((c) => c.id !== id)),
          3000,
        ),
      );
    });
    return () => {
      stop();
      timers.forEach((t) => clearTimeout(t));
    };
  }, []);
  return cheers.map(
    ({ id, deck, from, glyph }) =>
      samePlay(deck, decks[deck.side]) && (
        <Pin
          key={id}
          className="deckCheer"
          style={deckTone(deck.side)}
          places={deckPlaces(deck.side)}
        >
          <strong>Deck {deck.side + 1}</strong> <span>{glyph}</span>{" "}
          <bdi>{from || "Listener"}</bdi>
        </Pin>
      ),
  );
}

// Two rings and a name, in the color of the DJ who points.
export function PingPin({
  places,
  color,
  name,
}: {
  places: Places;
  color: Hex;
  name: string;
}) {
  const ink = swatchInk(color);
  return (
    <Pin
      plain
      className="pingPin"
      places={places}
      style={{ "--tone": color, "--tone-ink": ink } as CSSProperties}
    >
      <svg aria-hidden="true">
        {[0, 1].map((ring) => (
          <g key={ring}>
            <circle stroke={ink} />
            <circle stroke={color} />
          </g>
        ))}
      </svg>
      <bdi>{name}</bdi>
    </Pin>
  );
}

function Pings({ group }: { group: RoomGroup }) {
  return group.pings?.map(({ id, role, places }) => (
    <PingPin
      key={id}
      places={places}
      color={djColor(group.people.find((p) => p.role === role) ?? { role })}
      name={roleName(role, group)}
    />
  ));
}

// A stroke is as old as its first appearance here, or since it lost its pin.
function leaving(marks: RoomMessage[], arrived: Map<number, number>) {
  const going = marks.flatMap((mark) => {
    const ms = leavingMs(mark);
    if (ms === undefined) return [];
    const { id, role } = mark;
    const seen = arrived.get(id) ?? performance.now();
    arrived.set(id, seen);
    return [{ id, role, seen, ms }];
  });
  const here = new Set(going.map(({ id }) => id));
  for (const id of arrived.keys()) if (!here.has(id)) arrived.delete(id);
  return leavingTimes(going);
}

export function RoomMessages({ room, decks }: Props) {
  const show = useSetting("room.showAnnotations");
  const hidden = useSetting("room.hideReactions");
  const arrived = useRef(new Map<number, number>());
  const g = room.group;
  if (!room.online || !g || g.ended) return null;
  const me = g.people.find((p) => p.role === room.role);
  if (!me?.live) return null;
  const marks =
    show && g.settings?.annotations && me.access !== "listener"
      ? g.annotations
      : undefined;
  const leaves = leaving(marks ?? [], arrived.current);
  return createPortal(
    <>
      <div
        className="roomMessages"
        role="status"
        aria-live="polite"
        aria-relevant="additions"
        data-agent-secret
      >
        {!hidden && g.settings?.reactions && g.settings.deck_reactions && (
          <DeckReactions decks={decks} />
        )}
        {marks && <Pings group={g} />}
        {marks?.map((mark) => {
          const { id, role, message } = mark;
          const who = roleName(role, g);
          const color = djColor(
            g.people.find((p) => p.role === role) ?? { role },
          );
          // On a current clock the snapshot is the sole source of visibility.
          // A local fade would disagree after reconnect or while the UI was busy.
          const shared = g.settings?.chat_and_pins ? " sharedMark" : "";
          if (message.kind === "drawing") {
            return (
              <Pin
                drawing={id}
                key={id}
                className={
                  "inkPin" + shared + (message.pinned ? " pinnedInk" : "")
                }
                places={message.places}
              >
                <Ink
                  color={color}
                  points={message.points}
                  who={who}
                  times={message.times}
                  leaves={leaves.get(id)}
                />
              </Pin>
            );
          }
          const controls = shared && <MarkControls mark={mark} me={me} />;
          if (message.kind === "cut") {
            const d = message.deck;
            return (
              samePlay(d, decks[d.side]) && (
                <Pin
                  key={id}
                  className={"cutPin" + shared}
                  places={deckPlaces(d.side)}
                  style={deckTone(d.side)}
                >
                  <strong>{who}</strong>
                  <span>I’ll cut deck {d.side + 1}</span>
                  {controls}
                </Pin>
              )
            );
          }
          return (
            <Pin
              key={id}
              className={"notePin" + shared}
              places={message.places}
              style={{ "--tone": color } as CSSProperties}
            >
              <strong dir="auto">{who}</strong>
              {controls}
              <bdi>{message.text}</bdi>
            </Pin>
          );
        })}
      </div>
      {marks && g.settings?.chat_and_pins && (
        <StrokeMenu marks={marks} me={me} />
      )}
    </>,
    document.body,
  );
}
