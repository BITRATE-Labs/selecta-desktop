import { useRef } from "react";
import {
  act,
  blank,
  letter,
  roleName,
  issue,
  type Deck,
  type Room,
  type Side,
  type Role,
  mayUse,
} from "./api";
import { withPeople } from "./room-control";
import { Icon } from "./icons";
import { hint } from "./deck-hints";
import "./pass-deck.css";

type Props = { room: Room; d: Deck; i: Side };

function LockedDeck({ room, d, i }: Props) {
  const deck = letter(i);
  const owner = d.owner ? roleName(d.owner, room.group) : "Listen only";
  return (
    <span
      className="deckAccess"
      data-id={"deck-lock-" + i}
      {...hint("Deck " + deck + " locked", owner)}
    >
      <Icon name="lock" size={12} />
      <span data-id={"owner-" + i} data-voice={d.owner ?? undefined}>
        {owner}
      </span>
    </span>
  );
}

function OtherDeck({ room, d, i }: Props) {
  const { role, group } = room;
  const target = d.recipient;
  const deck = letter(i);
  const name = (id: Role) => roleName(id, group);
  const incoming = !!d.owner && d.offered && (!target || target === role);
  const locked = !mayUse(d, { room });
  const lock = locked && <LockedDeck room={room} d={d} i={i} />;
  if (!d.owner && locked) return lock;
  if (!d.owner)
    return (
      <button
        disabled={!room.online}
        data-id={"claim-" + i}
        onClick={() => act(i, d, "claim")}
      >
        Take deck {deck}
      </button>
    );
  return (
    <>
      {lock || (
        <span
          data-id={"owner-" + i}
          data-voice={d.owner ?? undefined}
          data-hint="Shared control"
        >
          {name(d.owner)}
          {target && !incoming ? " → " + name(target) : ""}
        </span>
      )}
      {incoming && (
        <button
          className="acceptPair"
          data-id={"accept-" + i}
          {...hint("Accept deck " + deck, "From " + name(d.owner))}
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
    </>
  );
}

function recipients({ role, group }: Room) {
  // Anonymous listeners can't play. Named ones can take a passed deck.
  return (
    group?.people.filter(
      (p) => p.role !== role && p.live && (p.access !== "listener" || !!p.name),
    ) ?? []
  );
}

function PassControls({ room, d, i }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const { group } = room;
  const deck = letter(i);
  const title = "Pass deck " + deck;
  const onAir = !!(d.playing || d.jog?.touch || d.jog?.frames);
  const people = recipients(room);
  const to = people.length === 1 ? people[0].role : undefined;
  const name = (id: Role) => roleName(id, group);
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
  return (
    <>
      <span
        className="yourDeck"
        data-id={"owner-" + i}
        data-voice={d.owner ?? undefined}
      >
        You
      </span>
      {!group || to ? (
        <button
          className="passButton"
          disabled={!room.online}
          data-id={"pass-" + i}
          aria-label={title + " to " + (to ? name(to) : "a friend")}
          data-hint={title}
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
                Math.max(8, Math.min(innerWidth - 266, r.right - 224)) + "px";
              menu.current.style.top =
                Math.max(8, Math.min(innerHeight - 304, r.bottom + 5)) + "px";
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
          {...hint("Release deck " + deck, "Anyone can take it")}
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
  );
}

/** Alone, only a deck that is not the DJ's own needs its controls. */
export function showsOwner(room: Room | undefined, d: Deck): room is Room {
  if (!room || room.role === "solo") return false;
  const mine = d.owner ? d.owner === room.role && !d.offered : d.id === blank;
  return !mine || withPeople(room);
}

export function PassDeck({ room, d, i }: Props) {
  const waiting = d.recipient
    ? "Waiting for " + roleName(d.recipient, room.group)
    : "Waiting for a DJ";
  return (
    <div className="ownership">
      {!d.owner || d.owner !== room.role ? (
        <OtherDeck room={room} d={d} i={i} />
      ) : d.offered ? (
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
        <PassControls room={room} d={d} i={i} />
      )}
    </div>
  );
}
