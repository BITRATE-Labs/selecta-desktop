import type { Person, RoomMessage } from "./api";
import { Icon } from "./icons";
import { sendAnnotation } from "./public-rooms";

// Each desk waits for the same clock snapshot, including the one that clicked.
// An old X must have no effect if a DJ pinned the mark in the meantime.
export function MarkControls({ mark, me }: { mark: RoomMessage; me: Person }) {
  const { id, role, message } = mark;
  const canPin =
    message.kind !== "cut" &&
    (role === me.role || me.access === "owner" || me.access === "moderator");
  const pinned = message.kind !== "cut" && !!message.pinned;
  const label = pinned ? "Unpin for all DJs" : "Pin for all DJs";
  return (
    <div className="markControls" data-mark={id}>
      {canPin ? (
        <button
          type="button"
          className="bare"
          data-id={pinned ? "unpin-annotation" : "pin-annotation"}
          aria-label={label}
          data-hint={label}
          aria-pressed={pinned}
          onClick={() =>
            void sendAnnotation({ kind: "set_pin", id, pinned: !pinned })
          }
        >
          <Icon name="pin" size={15} />
        </button>
      ) : pinned ? (
        <span
          role="img"
          aria-label="Pinned"
          data-hint="Only the author, host or a moderator can unpin this"
        >
          <Icon name="pin" size={15} />
        </span>
      ) : null}
      {!pinned && (
        <button
          type="button"
          className="bare"
          data-id="dismiss-annotation"
          aria-label="Dismiss for all DJs"
          data-hint="Dismiss for all DJs"
          onClick={() => void sendAnnotation({ kind: "dismiss", id })}
        >
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );
}
