import { memo } from "react";
import type { RoomGroup } from "./desk-snapshot";
import { Icon } from "./icons";

type Visits = NonNullable<RoomGroup["visits"]>;
const verbs = { created: "created the room", joined: "joined", left: "left" };
const time = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const day = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const Event = memo(function Event({
  name,
  kind,
  at_ms,
  listener,
}: Visits[number]) {
  const at = new Date(at_ms);
  const valid = Number.isFinite(at.getTime()) && at_ms > 0;
  return (
    <li data-event={kind}>
      <time
        dateTime={valid ? at.toISOString() : undefined}
        data-hint={valid ? at.toString() : undefined}
      >
        {valid ? (
          <>
            <span>{day.format(at)}</span> {time.format(at)}
          </>
        ) : (
          "—"
        )}
      </time>
      <span>
        <strong>{name || (listener ? "A listener" : "A DJ")}</strong>{" "}
        {verbs[kind]}
        {name && listener && kind === "joined" ? " as a listener" : ""}
      </span>
    </li>
  );
});

export function RoomHistory({ visits }: Pick<RoomGroup, "visits">) {
  if (!visits?.length) return null;
  return (
    <details className="roomSection" data-id="room-history">
      <summary>
        <Icon name="clock" size={15} />
        Room history
        <span>
          {visits.length === 100
            ? "Latest 99 + creation"
            : visits.length === 1
              ? "1 event"
              : visits.length + " events"}
        </span>
        <Icon name="down" size={13} />
      </summary>
      <ol className="visits" aria-label="Recent room activity, newest first">
        {visits
          .slice()
          .reverse()
          .map((visit, i) => (
            <Event key={visits.length - i} {...visit} />
          ))}
      </ol>
    </details>
  );
}
