import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "./room-people";
import { respond, useRoomFeed } from "./public-rooms";
import { request } from "./window-tools";
import type { Role } from "./api";
import type { Feed } from "./shell-rules";
import "./join-requests.css";

const shown = 3;

/** Flash the taskbar for someone new while another app is in front. */
export function JoinAttention() {
  const { incoming, host } = useRoomFeed();
  const known = useRef<string[]>([]);
  useEffect(() => {
    const roles = host ? incoming.map((x) => x.role) : [];
    const fresh = roles.some((role) => !known.current.includes(role));
    known.current = roles;
    if (fresh && "__TAURI_INTERNALS__" in window && !document.hasFocus())
      request("attention");
  }, [incoming, host]);
  return null;
}

function JoinRequest({ from }: { from: Feed["incoming"][number] }) {
  const [sure, ask] = useState(false);
  const who = from.name || "A listener";
  return (
    <li>
      <Avatar
        person={{
          ...from.person,
          name: from.person?.name || who,
          role: from.role as Role,
          color: from.person?.color ?? undefined,
          profile: from.person?.profile ?? undefined,
        }}
      />
      {sure ? (
        <>
          <span className="joinText">
            Never let <b dir="auto">{who}</b> ask again?
          </span>
          <button
            className="dangerAction"
            data-id="never-confirm"
            onClick={() => void respond(from.role, false, true)}
          >
            Never
          </button>
          <button data-id="never-cancel" onClick={() => ask(false)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <span className="joinText">
            <b dir="auto" data-hint-clip>
              {who}
            </b>{" "}
            <span>asks to DJ</span>
          </span>
          <button
            className="primary"
            data-id="accept-request"
            aria-label={"Accept " + who}
            onClick={() => void respond(from.role, true)}
          >
            Accept
          </button>
          <button
            data-id="decline-request"
            aria-label={"Decline " + who}
            onClick={() => void respond(from.role, false)}
          >
            Decline
          </button>
          <button
            data-id="never-request"
            aria-label={"Never let " + who + " ask again"}
            onClick={() => ask(true)}
          >
            Never
          </button>
        </>
      )}
    </li>
  );
}

/** Over the library, or over the title bar while the decks have the window.
 * join-requests.css shows one of the two. */
export function JoinRequests({ bar = false }: { bar?: boolean }) {
  const { incoming, host } = useRoomFeed();
  const roles = incoming.map((x) => x.role).join();
  const moved = useRef(-Infinity);
  useLayoutEffect(() => {
    moved.current = performance.now();
  }, [roles]);
  if (!host || !incoming.length) return null;
  const list = incoming.slice(0, bar ? 1 : shown);
  const more = incoming.length - list.length;
  return (
    <ul
      className="joinRequests"
      data-bar={bar || undefined}
      aria-label="Requests to DJ"
      aria-live="polite"
      // The keyboard stays with the decks.
      onMouseDown={(e) => e.preventDefault()}
      // Another host may have answered under this pointer just now.
      onClickCapture={(e) => {
        if (performance.now() - moved.current < 350) e.stopPropagation();
      }}
    >
      {more > 0 && (
        <li className="joinMore">{more + (bar ? " more" : " more waiting")}</li>
      )}
      {list.reverse().map((from) => (
        <JoinRequest key={from.role} from={from} />
      ))}
    </ul>
  );
}
