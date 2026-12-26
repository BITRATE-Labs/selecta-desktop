import { useRef } from "react";
import {
  act,
  letter,
  roleName,
  issue,
  type Deck,
  type Room,
  type Side,
  type Role,
  mayUse,
} from "./api";
import { Icon } from "./icons";
import { hint } from "./deck-hints";
import "./pass-deck.css";

export function PassDeck({ room, d, i }: { room: Room; d: Deck; i: Side }) {
  const menu = useRef<HTMLDivElement>(null);
  const { role, group } = room;
  const target = d.recipient;
  const deck = letter(i);
  const title = "Pass deck " + deck;
  const onAir = !!(d.playing || d.jog?.touch || d.jog?.frames);
  // Anonymous listeners can't play. Named ones can take a passed deck.
  const people =
    group?.people.filter(
      (p) => p.role !== role && p.live && (p.access !== "listener" || !!p.name),
    ) ?? [];
  const to = people.length === 1 ? people[0].role : undefined;
  const name = (id: Role) => roleName(id, group);
  const incoming = !!d.owner && d.offered && (!target || target === role);
  const waiting = target ? "Waiting for " + name(target) : "Waiting for a DJ";
  function pass(to: Role | null) {
    menu.current?.hidePopover();
    void issue("control", {
      change: {
        op: "offer",
        side: i,
        value: 1,
        id: d.id,
        rev: d.rev,
        pass_id: d.pass_id,
        recipient: to,
      },
    });
  }
  const locked = !mayUse(d, { room });
  const owner = d.owner ? name(d.owner) : "Listen only";
  const lock = locked && (
    <span
      className="deckAccess"
      data-id={"deck-lock-" + i}
      {...hint(
        "Deck " + deck + " locked",
        (d.owner ? owner + " controls this deck. " : "") +
          "You can still listen on headphones.",
      )}
    >
      <Icon name="lock" size={12} />
      <span data-id={"owner-" + i}>{owner}</span>
    </span>
  );
  if (!d.owner && locked) return <div className="ownership">{lock}</div>;
  if (!d.owner)
    return (
      <div className="ownership">
        <button
          disabled={!room.online}
          data-id={"claim-" + i}
          onClick={() => act(i, d, "claim")}
        >
          Take deck {deck}
        </button>
      </div>
    );
  if (d.owner !== role)
    return (
      <div className="ownership">
        {lock || (
          <span
            data-id={"owner-" + i}
            {...hint(
              "Deck " + deck + " control",
              "Shared control with " + owner + ".",
            )}
          >
            {name(d.owner)}
            {target && !incoming ? " → " + name(target) : ""}
          </span>
        )}
        {incoming && (
          <button
            className="acceptPair"
            data-id={"accept-" + i}
            {...hint(
              "Accept deck " + deck,
              name(d.owner) + " is passing you control. Playback continues.",
            )}
            disabled={!room.online}
            onClick={() => act(i, d, "claim")}
          >
            Accept deck
          </button>
        )}
        {incoming && target && (
          <button
            data-id={"decline-" + i}
            aria-label={"Decline deck " + deck}
            disabled={!room.online}
            onClick={() => act(i, d, "decline")}
          >
            Decline
          </button>
        )}
      </div>
    );
  return (
    <div className="ownership">
      {d.offered ? (
        <>
          <span data-id={"waiting-" + i} aria-label={waiting}>
            {waiting}
          </span>
          <button
            data-id={"cancel-pass-" + i}
            disabled={!room.online}
            onClick={() => act(i, d, "offer", 0)}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <span className="yourDeck" data-id={"owner-" + i}>
            You
          </span>
          {!group || to ? (
            <button
              className="passButton"
              disabled={!room.online}
              data-id={"pass-" + i}
              aria-label={title + " to " + (to ? name(to) : "a friend")}
              {...hint(title, "You keep control until the other DJ accepts.")}
              onClick={() => pass(to ?? null)}
            >
              <Icon name="arrow" size={12} />
              <span>Pass to {to ? name(to) : "a friend"}</span>
            </button>
          ) : people.length > 1 ? (
            <button
              className="passButton"
              disabled={!room.online}
              data-id={"pass-" + i}
              popoverTarget={"handoff-" + i}
              aria-label={title}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                if (menu.current) {
                  menu.current.style.left =
                    Math.max(8, Math.min(innerWidth - 266, r.right - 224)) +
                    "px";
                  menu.current.style.top =
                    Math.max(8, Math.min(innerHeight - 304, r.bottom + 5)) +
                    "px";
                }
              }}
            >
              <Icon name="arrow" size={12} />
              Pass deck…
            </button>
          ) : null}
          {!onAir && (
            <button
              data-id={"release-" + i}
              disabled={!room.online}
              onClick={() => act(i, d, "release")}
              {...hint(
                "Release deck " + deck,
                "Make this paused deck available to everyone.",
              )}
            >
              Release
            </button>
          )}
          {people.length > 1 && (
            <div
              className="handoffMenu"
              ref={menu}
              popover="auto"
              id={"handoff-" + i}
              role="group"
              aria-label={title}
            >
              <strong>{title} to</strong>
              <p>You stay in control until they accept.</p>
              {people.map((p) => (
                <button
                  type="button"
                  data-id={"pass-" + i + "-" + p.role}
                  key={p.role}
                  onClick={() => pass(p.role)}
                >
                  <Icon name="people" size={14} />
                  {name(p.role)}
                </button>
              ))}
              <button data-id={"pass-" + i + "-any"} onClick={() => pass(null)}>
                <Icon name="arrow" size={14} />
                First DJ to accept
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
