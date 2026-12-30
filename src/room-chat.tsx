import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { roleName, type Person, type RoomGroup } from "./api";
import { Icon } from "./icons";
import { sendAnnotation } from "./public-rooms";
import { djColor } from "./room-identity";
import { ChatPosition } from "./room-chat-dock";
import { MarkControls } from "./room-mark-controls";
import { djMessage } from "./shell-rules";
import { useRoomPopover } from "./use-room-popover";
import { ChatEmoji } from "./chat-emoji";
import "./room-chat.css";

type Props = { group: RoomGroup; me: Person };

const Line = memo(function Line({
  name,
  text,
  color,
}: {
  name: string;
  text: string;
  color: string;
}) {
  return (
    <div style={{ "--speaker": color } as CSSProperties}>
      <bdi>{name}</bdi> <bdi>{text}</bdi>
    </div>
  );
});

export function DjChat({
  group,
  me,
  open,
  unread,
  dock,
  close,
}: Props & {
  open: boolean;
  unread: boolean;
  dock: HTMLElement | null;
  close: () => void;
}) {
  const [draft, edit] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const latest = group.chat?.at(-1);
  const [expired, expire] = useState(0);
  const id = latest?.id;
  useEffect(() => {
    if (!id) return;
    const timer = window.setTimeout(() => expire(id), 7000);
    return () => clearTimeout(timer);
  }, [id]);
  useLayoutEffect(() => {
    if (!dock && !open) following.current = true;
    const box = log.current;
    if (box && (following.current || latest?.role === me.role))
      box.scrollTop = box.scrollHeight;
  }, [dock, open, latest?.id, latest?.role, me.role]);
  if (!dock && !open) {
    if (!unread || !latest || expired === latest.id) return null;
    return createPortal(
      <div
        data-agent-secret
        role="status"
        className="chatNotice"
        key={latest.id}
        style={
          {
            "--speaker": djColor(
              group.people.find((p) => p.role === latest.role) ?? latest,
            ),
          } as CSSProperties
        }
      >
        <bdi>{roleName(latest.role, group)}</bdi> <bdi>{latest.text}</bdi>
      </div>,
      document.body,
    );
  }
  const body = (
    <div className="djChat" data-agent-secret>
      <ChatPosition docked={!!dock} close={close} />
      {(latest || dock) && (
        <div
          className="djLog"
          role="log"
          aria-label="DJ chat"
          ref={log}
          tabIndex={0}
          onScroll={(e) => {
            const box = e.currentTarget;
            following.current =
              box.scrollTop + box.clientHeight >= box.scrollHeight - 5;
          }}
        >
          {!latest && <p>Only DJs in this room can read this chat.</p>}
          {group.chat?.map(({ id, role, text }) => (
            <Line
              key={id}
              color={djColor(
                group.people.find((p) => p.role === role) ?? { role },
              )}
              name={role === me.role ? "You" : roleName(role, group)}
              text={text}
            />
          ))}
        </div>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const text = draft.trim();
          if (!text) return;
          input.current?.focus({ preventScroll: true });
          if (await sendAnnotation({ kind: "chat", text })) {
            edit((current) => (current === draft ? "" : current));
          }
        }}
      >
        <input
          ref={input}
          data-id="dj-chat"
          aria-label="Message DJs"
          placeholder="Message DJs…"
          dir="auto"
          autoComplete="off"
          data-agent-secret
          value={draft}
          onChange={(e) => edit(djMessage(e.target.value))}
        />
        <ChatEmoji input={input} edit={edit} />
        <button
          type="submit"
          className="primary"
          disabled={!draft.trim()}
          data-id="dj-chat-send"
        >
          Send
        </button>
      </form>
    </div>
  );
  return dock ? createPortal(body, dock) : body;
}

type EraseProps = { group: RoomGroup; me?: Person; close?: () => void };
export function ClearAllDrawings({ group, me, close }: EraseProps) {
  if (
    !me ||
    (me.access !== "owner" && me.access !== "moderator") ||
    !group.settings?.annotations ||
    !group.settings.chat_and_pins
  )
    return null;
  const drawings =
    group.annotations?.filter((m) => m.message.kind === "drawing") ?? [];
  const supported = !!group.settings.clear_pinned_drawings;
  const hasPins = drawings.some(
    (m) => m.message.kind === "drawing" && m.message.pinned,
  );
  const allowed = drawings.some(
    (m) => m.message.kind === "drawing" && (supported || !m.message.pinned),
  );
  return (
    <ClearAction
      enabled={allowed && me.live && me.connected}
      includePins={supported}
      hasPins={hasPins}
      close={close}
    />
  );
}

function ClearAction({
  enabled,
  includePins,
  hasPins,
  close,
}: {
  enabled: boolean;
  includePins: boolean;
  hasPins: boolean;
  close?: () => void;
}) {
  const fromMenu = !!close;
  const target = fromMenu ? "" : "room-";
  const label =
    hasPins && !includePins ? "Clear unpinned drawings" : "Clear all drawings";
  const prompt =
    includePins && hasPins
      ? "Clear all drawings, including pinned ones?"
      : label + " for everyone?";
  const { trigger, panel } = useRoomPopover("below");
  const cancel = () => panel.current?.hidePopover();
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="bare clearRoomInk"
        data-id={target + "clear-all-drawings"}
        disabled={!enabled}
        popoverTarget={target + "erase-ink"}
        data-hint={
          hasPins && !includePins
            ? "Update the room host to clear pinned drawings"
            : includePins
              ? "Includes pinned drawings"
              : undefined
        }
      >
        <Icon name="trash" size={16} />
        {label}
      </button>
      <div
        className="confirmInk"
        ref={panel}
        id={target + "erase-ink"}
        popover="auto"
        role="group"
        aria-label={prompt}
      >
        <span>{prompt}</span>
        <button
          type="button"
          data-id={target + "cancel-clear-drawings"}
          className="bare"
          onClick={cancel}
        >
          Cancel
        </button>
        <button
          type="button"
          data-id={target + "confirm-clear-drawings"}
          disabled={!enabled}
          onClick={() => {
            cancel();
            close?.();
            void sendAnnotation({
              kind: "clear_drawings",
              all: true,
              ...(includePins && { include_pinned: true }),
            });
          }}
        >
          Clear
        </button>
      </div>
    </>
  );
}

export function DrawingActions({
  group,
  me,
  close,
  pin,
}: Props & {
  close: () => void;
  pin: () => void;
}) {
  const drawings =
    group.annotations?.filter((mark) => mark.message.kind === "drawing") ?? [];
  const own = drawings.some(
    (m) =>
      m.role === me.role && m.message.kind === "drawing" && !m.message.pinned,
  );
  const hasPins = drawings.some(
    (m) => m.message.kind === "drawing" && m.message.pinned,
  );
  return (
    <>
      <button
        type="button"
        data-id="pin-drawing"
        data-hint="Keep a drawing on every DJ’s desk"
        onClick={() => {
          close();
          pin();
        }}
      >
        <Icon name="pin" size={17} /> Pin drawing <kbd>Alt + Shift + drag</kbd>
      </button>
      <ClearAllDrawings group={group} me={me} close={close} />
      {!!drawings.length && (
        <details className="inkList">
          <summary data-id="manage-drawings">
            Drawings · {drawings.length}
          </summary>
          <div>
            {drawings.map((mark) => {
              const { role, message } = mark;
              if (message.kind !== "drawing") return null;
              const w = Math.max(
                1,
                ...message.points.map(([x]) => Math.abs(x)),
              );
              const h = Math.max(
                1,
                ...message.points.map(([, y]) => Math.abs(y)),
              );
              const color = djColor(
                group.people.find((p) => p.role === role) ?? { role },
              );
              const name = role === me.role ? "You" : roleName(role, group);
              return (
                <div className="inkRow" key={mark.id}>
                  <svg
                    aria-hidden="true"
                    viewBox={[-w, -h, 2 * w, 2 * h].join(" ")}
                  >
                    <polyline
                      vectorEffect="non-scaling-stroke"
                      stroke={color}
                      points={message.points.map((p) => p.join(",")).join(" ")}
                    />
                  </svg>
                  <bdi>{name}</bdi>
                  <MarkControls me={me} mark={mark} />
                </div>
              );
            })}
          </div>
        </details>
      )}
      <button
        type="button"
        data-id="clear-drawings"
        disabled={!own}
        onClick={() => {
          close();
          void sendAnnotation({ kind: "clear_drawings", all: false });
        }}
      >
        <Icon name="trash" size={17} />{" "}
        {hasPins ? "Clear my unpinned drawings" : "Clear my drawings"}
      </button>
    </>
  );
}
