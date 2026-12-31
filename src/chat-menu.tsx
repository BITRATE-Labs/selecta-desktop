import { useState } from "react";
import type { ChatLine, Person, Role, Room, RoomGroup } from "./api";
import type { Point } from "./crate";
import { Icon } from "./icons";
import { Flyout } from "./library-menus";
import { sendAnnotation } from "./public-rooms";
import { PersonOptions, type Choice } from "./room-people";

export type ChatTarget = {
  at: Point;
  /** The open popover, so a click in the menu doesn't dismiss it. */
  parent: HTMLElement | null;
} & ({ person: Person } | { line: ChatLine; sure?: boolean });

export function deleteMessage({ message }: ChatLine) {
  if (message) void sendAnnotation({ kind: "delete_chat", id: message });
}

function MessageOptions({
  line,
  own,
  asked,
  author,
  close,
}: {
  line: ChatLine;
  own: boolean;
  asked?: boolean;
  author: string;
  close: () => void;
}) {
  const [sure, confirm] = useState(asked);
  const remove = () => {
    deleteMessage(line);
    close();
  };
  if (sure)
    return (
      <div className="confirmDJ">
        <h3>
          Delete <bdi>{author}</bdi>’s message?
        </h3>
        <div className="roomButtons">
          <button onClick={close}>Cancel</button>
          <button
            className="dangerAction"
            data-id="confirm-delete-message"
            onClick={remove}
          >
            Delete
          </button>
        </div>
      </div>
    );
  return (
    <button
      type="button"
      className="bare roomDanger"
      data-id="delete-chat"
      onClick={(e) => (own || e.shiftKey ? remove() : confirm(true))}
    >
      <Icon name="trash" size={17} />
      Delete
    </button>
  );
}

export function ChatMenu({
  target,
  r,
  g,
  name,
  close,
  pick,
}: {
  target: ChatTarget;
  r: Room;
  g: RoomGroup;
  name: (role: Role) => string;
  close: () => void;
  pick: (person: Person, action: Choice) => void;
}) {
  const who = "person" in target ? target.person : undefined;
  // What they may do now, not when the menu opened.
  const person = who && (g.people.find((p) => p.role === who.role) ?? who);
  return (
    <Flyout
      at={target.at}
      label={person ? name(person.role) : "Message"}
      parent={target.parent}
      close={close}
    >
      <div className="djOptions chatOptions" data-agent-secret>
        {person && (
          <>
            <strong dir="auto">{name(person.role)}</strong>
            <PersonOptions
              chat
              r={r}
              g={g}
              person={person}
              back={close}
              pick={(action) => {
                pick(person, action);
                close();
              }}
            />
          </>
        )}
        {"line" in target && (
          <MessageOptions
            line={target.line}
            own={target.line.role === r.role}
            asked={target.sure}
            author={name(target.line.role)}
            close={close}
          />
        )}
      </div>
    </Flyout>
  );
}
