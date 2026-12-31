import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  letter,
  roleName,
  type ChatLine,
  type Person,
  type Role,
  type Room,
  type RoomGroup,
} from "./api";
import type { Activity } from "./chat-activity";
import { ChatMenu, deleteMessage, type ChatTarget } from "./chat-menu";
import { Icon } from "./icons";
import { sendAnnotation, useRoomFeed } from "./public-rooms";
import { displayName, djColor } from "./room-identity";
import { ConfirmAction, type Choice } from "./room-people";
import { ChatPosition } from "./room-chat-dock";
import { MarkControls } from "./room-mark-controls";
import { djMessage } from "./shell-rules";
import { useSetting } from "./settings-store";
import { useRoomPopover } from "./use-room-popover";
import { ChatEmoji } from "./chat-emoji";
import { Pop } from "./widgets";
import "./room-chat.css";

type Props = { group: RoomGroup; me: Person };

/** The last message from another DJ that can still be read. */
export const lastHeard = (group: RoomGroup, me: Person) =>
  group.chat?.findLast((l) => !l.deleted && l.role !== me.role);

// `person` opens a menu. The arrow keys move between these in the log.
function Name({ person, children }: { person?: Role; children: ReactNode }) {
  if (!person) return <bdi>{children}</bdi>;
  return (
    <bdi
      role="button"
      aria-haspopup="dialog"
      tabIndex={-1}
      data-stop
      data-person={person}
    >
      {children}
    </bdi>
  );
}

const Line = memo(function Line({
  id,
  person,
  name,
  text,
  color,
  deleted,
  deletable,
}: {
  id: number;
  person?: Role;
  name: string;
  text: string;
  color: string;
  deleted: boolean;
  deletable: boolean;
}) {
  return (
    <div
      style={{ "--speaker": color } as CSSProperties}
      data-line={id}
      data-deleted={deleted || undefined}
      aria-live={deleted ? "off" : undefined}
    >
      <Name person={person}>{name}</Name> <bdi>{text}</bdi>
      {deletable && (
        <button
          type="button"
          className="bare"
          tabIndex={-1}
          data-stop
          data-id="delete-message"
          aria-label="Delete message"
          data-hint="Delete message"
        >
          <Icon name="trash" size={15} />
        </button>
      )}
    </div>
  );
});

// A screen reader finds these in the log but isn't interrupted by them.
const Did = memo(function Did({
  person,
  name,
  text,
  track,
  deck,
}: Pick<Activity, "name" | "text" | "track" | "deck"> & { person?: Role }) {
  return (
    <p className="djActivity" aria-live="off">
      <Name person={person}>{name}</Name> {text}{" "}
      {track && (
        <>
          <bdi>{track}</bdi> on{" "}
        </>
      )}
      {deck !== undefined && "deck " + letter(deck)}
    </p>
  );
});

type ChatProps = Props & {
  room: Room;
  open: boolean;
  unread: boolean;
  dock: HTMLElement | null;
  close: () => void;
};

export function DjChat(props: ChatProps) {
  const [asked, ask] = useState<{ person: Person; action: Choice }>();
  const done = () => ask(undefined);
  return (
    <>
      <Chat {...props} pick={(person, action) => ask({ person, action })} />
      {asked &&
        createPortal(
          <Pop title={asked.action.prompt} close={done}>
            <ConfirmAction
              titled
              {...asked}
              me={props.me.role}
              cancel={done}
              done={done}
            />
          </Pop>,
          document.body,
        )}
    </>
  );
}

function Chat({
  room,
  group,
  me,
  pick,
  open,
  unread,
  dock,
  close,
}: ChatProps & { pick: (person: Person, action: Choice) => void }) {
  const [draft, edit] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const latest = group.chat?.at(-1);
  const feed = useRoomFeed();
  const activity = useSetting("room.chatActivity") ? feed.activity : [];
  const happened = activity.at(-1)?.id;
  const [target, aim] = useState<ChatTarget>();
  const heard = lastHeard(group, me);
  const [expired, expire] = useState(0);
  const id = heard?.id;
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
  useLayoutEffect(() => {
    const box = log.current;
    if (box && following.current) box.scrollTop = box.scrollHeight;
  }, [happened]);
  if (!dock && !open) {
    if (!unread || !heard || heard.id <= expired) return null;
    return createPortal(
      <div
        data-agent-secret
        role="status"
        className="chatNotice"
        key={heard.id}
        style={
          {
            "--speaker": djColor(
              group.people.find((p) => p.role === heard.role) ?? heard,
            ),
          } as CSSProperties
        }
      >
        <bdi>{roleName(heard.role, group)}</bdi> <bdi>{heard.text}</bdi>
      </div>,
      document.body,
    );
  }
  const left = (role: Role) => feed.gone.find((p) => p.role === role);
  const person = (role: Role) =>
    group.people.find((p) => p.role === role) ?? left(role);
  const name = (role: Role) => {
    if (role === me.role) return "You";
    const gone = left(role);
    return (gone && displayName(gone, group.people)) || roleName(role, group);
  };
  const other = (role?: Role) =>
    role && role !== me.role && person(role) ? role : undefined;
  const mayDelete = (line: ChatLine) =>
    !line.deleted && (line.role === me.role || me.access !== "member");
  const deleted = ({ role, deleted: by }: ChatLine) =>
    "Message deleted" +
    (by === role ? "" : " by " + (by === me.role ? "you" : name(by!)));

  // Names, messages and their buttons share these handlers.
  const point = (
    e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
    el: Element,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const box = el.getBoundingClientRect();
    return {
      at:
        "clientX" in e && (e.clientX || e.clientY)
          ? { x: e.clientX, y: e.clientY }
          : { x: box.left, y: box.bottom },
      parent: el.closest<HTMLElement>("[popover]"),
    };
  };
  const named = (e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-person]");
    const who = el && person(el.dataset.person as Role);
    if (who) aim({ ...point(e, el), person: who });
    return !!who;
  };
  const written = (e: MouseEvent<HTMLElement>, button?: boolean) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-line]");
    const line = group.chat?.find((l) => l.id === Number(el?.dataset.line));
    if (!el || !line || !mayDelete(line)) return;
    const at = point(e, el);
    if (button && (line.role === me.role || e.shiftKey)) deleteMessage(line);
    else aim({ ...at, line, sure: button });
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" || e.key === " ") return void named(e);
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    const stops = [
      ...e.currentTarget.querySelectorAll<HTMLElement>("[data-stop]"),
    ];
    const at = stops.indexOf(e.target as HTMLElement);
    if (at < 0 && e.key === "ArrowDown") return;
    const next = stops.at(at < 0 ? -1 : Math.max(0, at - 1));
    e.preventDefault();
    e.stopPropagation();
    (e.key === "ArrowUp" ? next : stops[at + 1])?.focus();
  };
  const rows = [
    ...activity.map((line) => ({
      at: line.after + 0.5,
      row: (
        <Did
          key={"activity-" + line.id}
          person={other(line.role)}
          name={line.role && person(line.role) ? name(line.role) : line.name}
          text={line.text}
          track={line.track}
          deck={line.deck}
        />
      ),
    })),
    ...(group.chat ?? []).map((line) => ({
      at: line.id,
      row: (
        <Line
          key={line.id}
          id={line.id}
          person={other(line.role)}
          color={djColor(person(line.role) ?? line)}
          name={name(line.role)}
          text={line.deleted ? deleted(line) : line.text}
          deleted={!!line.deleted}
          deletable={mayDelete(line)}
        />
      ),
    })),
  ].sort((a, b) => a.at - b.at);
  const body = (
    <div className="djChat" data-agent-secret>
      <ChatPosition docked={!!dock} close={close} />
      {(rows.length > 0 || dock) && (
        <div
          className="djLog"
          role="log"
          aria-label="DJ chat"
          ref={log}
          tabIndex={0}
          onClick={(e) => {
            const el = e.target as Element;
            if (el.closest("[data-id=delete-message]")) written(e, true);
            else named(e);
          }}
          onContextMenu={(e) => {
            if (!named(e)) written(e);
          }}
          onKeyDown={keys}
          onScroll={(e) => {
            const box = e.currentTarget;
            following.current =
              box.scrollTop + box.clientHeight >= box.scrollHeight - 5;
          }}
        >
          {rows.map(({ row }) => row)}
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
      {target && (
        <ChatMenu
          target={target}
          r={room}
          g={group}
          name={name}
          close={() => aim(undefined)}
          pick={pick}
        />
      )}
    </div>
  );
  return dock ? createPortal(body, dock) : body;
}

type EraseProps = { group: RoomGroup; me: Person; close: () => void };
function ClearAllDrawings({ group, me, close }: EraseProps) {
  if (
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
  close: () => void;
}) {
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
        data-id="clear-all-drawings"
        disabled={!enabled}
        popoverTarget="erase-ink"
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
        id="erase-ink"
        popover="auto"
        role="group"
        aria-label={prompt}
      >
        <span>{prompt}</span>
        <button
          type="button"
          data-id="cancel-clear-drawings"
          className="bare"
          onClick={cancel}
        >
          Cancel
        </button>
        <button
          type="button"
          data-id="confirm-clear-drawings"
          disabled={!enabled}
          onClick={() => {
            cancel();
            close();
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
      {!!drawings.length && (
        <ClearAllDrawings group={group} me={me} close={close} />
      )}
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
      {!!drawings.length && (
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
      )}
    </>
  );
}
