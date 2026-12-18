import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { send } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import {
  getVrdexProfile,
  showVrdexPictures,
  storeVrdexPictures,
  storeVrdexProfile,
  eventPage,
  parseVrdexInput,
  parseVrdexEvent,
  parseVrdexPerson,
  playbackAvailability,
  playerUrl,
  type PlayerLink,
  type VrdexKind,
  type VrdexPerson,
  type VrdexProfile,
  type VrdexEvent,
} from "./vrdex-data";
import { VrdexSets } from "./vrdex-sets";
import "./vrdex.css";

export { getVrdexProfile, showVrdexPictures } from "./vrdex-data";

function unavailable(kind: VrdexKind, reason: unknown) {
  const message = String(reason);
  if (/test profiles stay offline/i.test(message))
    return "This test profile is offline. VRDex lookups are unavailable.";
  if (/429|rate.limit|too many|VRDex is busy/i.test(message))
    return "VRDex is busy. Try again in a minute.";
  if (/has changed|incomplete data/i.test(message))
    return "VRDex returned different or incomplete details. Check the link and try again.";
  if (
    /404|403|private|not found|withdraw|no longer|not public|no public|public DJ profile|unpublished/i.test(
      message,
    )
  )
    return kind === "event"
      ? "This event is unavailable. Check its public link."
      : "This profile is unavailable. Check its public link.";
  return "Couldn’t reach VRDex. Check your connection and try again.";
}

const fullDate = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const dateOnly = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
type CopyTarget = PlayerLink | "event-link";
type Result =
  | { kind: "person"; person: VrdexPerson }
  | { kind: "event"; event: VrdexEvent };

function Picture({ person }: { person: VrdexPerson }) {
  const [src, show] = useState("");
  const { slug, id, hasPicture } = person;
  useEffect(() => {
    if (!hasPicture) return;
    let active = true;
    send<string>("vrdex_picture", { slug, id })
      .then((value) => {
        if (
          active &&
          typeof value === "string" &&
          /^data:image\/(?:jpeg|webp|png);base64,[A-Za-z0-9+/]+=*$/.test(value)
        )
          show(value);
      })
      .catch(() => {
        /* The local initials stay visible. */
      });
    return () => {
      active = false;
    };
  }, [slug, id, hasPicture]);
  return src ? (
    <img data-id="vrdex-avatar" alt="" src={src} onError={() => show("")} />
  ) : (
    <Initials name={person.displayName} />
  );
}
function Initials({ name }: { name: string }) {
  return (
    <span aria-hidden="true" data-id="vrdex-initials">
      {name
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => Array.from(part)[0])
        .join("")
        .toUpperCase()}
    </span>
  );
}

function focusCopy(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

function EventCard({
  event,
  changed,
}: {
  event: VrdexEvent;
  changed: (message: string) => void;
}) {
  const [now, updateTime] = useState(Date.now);
  const [copied, report] = useState<CopyTarget>();
  const [manual, select] = useState("");
  const [pending, lookup] = useState<CopyTarget>();
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    const timer = window.setInterval(() => updateTime(Date.now()), 1000);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => report(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const note = playbackAvailability(event, now);
  const date =
    event.start !== undefined
      ? fullDate.format(event.start)
      : dateOnly.format(new Date(event.eventDate + "T00:00:00Z"));
  async function copy(target: CopyTarget) {
    lookup(target);
    select("");
    report(undefined);
    let url: string | null | undefined;
    try {
      // Recheck access and the exact event before copying. A late response
      // cannot export a replaced program or a different event with the same slug.
      const response = await send<unknown>("vrdex", {
        kind: "event",
        slug: event.slug,
      });
      if (!alive.current) return;
      const fresh = parseVrdexEvent(response, {
        slug: event.slug,
        community: event.community,
      });
      if (fresh && fresh.id === event.id)
        url =
          target === "event-link"
            ? eventPage(fresh)
            : playerUrl(fresh, target, Date.now());
      if (!url) {
        changed("The event or its player links changed. Look it up again.");
        return;
      }
    } catch (e) {
      if (alive.current) changed(unavailable("event", e));
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      if (alive.current) report(target);
    } catch {
      if (alive.current) select(url);
    } finally {
      if (alive.current) lookup(undefined);
    }
  }
  function button(target: CopyTarget, title: string, id = "event-link") {
    return (
      <button
        data-id={"vrdex-" + id}
        disabled={!!pending}
        type="button"
        onClick={() => void copy(target)}
        aria-label={
          target === "event-link" ? title : "Copy " + target.label + " link"
        }
      >
        <Icon name={copied === target ? "check" : "copy"} size={15} />
        <span aria-live="polite">
          {pending === target
            ? "Checking…"
            : copied === target
              ? "Copied"
              : title}
        </span>
      </button>
    );
  }
  const counts = { pc: 0, quest: 0 };
  return (
    <section className="vrdexEvent" data-id="vrdex-result">
      <div className="vrdexSummary">
        <div>
          {event.club && <small>{event.club}</small>}
          <h3>{event.title}</h3>
          <div className="vrdexDate">
            <Icon name="clock" />
            {date}
          </div>
        </div>
        {eventPage(event) && button("event-link", "Copy event link")}
      </div>
      <div className="vrdexPlayer" data-id="vrdex-player">
        {note ? (
          <span className={event.cancelled ? "bad" : ""}>{note}</span>
        ) : (
          event.players.map((link) => {
            const format = link.url.startsWith("rtspt:") ? "pc" : "quest";
            const n = ++counts[format];
            const id = "copy-" + format + (n === 1 ? "" : "-" + n);
            return (
              <div className="vrdexLink" key={id}>
                <div>
                  <strong>{link.label}</strong>{" "}
                  <span>{link.type === "vrcdn" ? "VRCDN" : link.type}</span>
                  <small>{link.url}</small>
                </div>
                {button(link, "Copy link", id)}
              </div>
            );
          })
        )}
      </div>
      {manual && (
        <label className="vrdexManual">
          Press Ctrl+C to copy
          <input
            readOnly
            value={manual}
            ref={focusCopy}
            onBlur={() => select("")}
          />
        </label>
      )}
      <div className="vrdexLineHead">
        <h4>Lineup</h4>
        {event.lineup.some((row) => row.start !== undefined) && (
          <small>Your local time</small>
        )}
      </div>
      {event.lineup.length ? (
        <ol data-id="vrdex-lineup" aria-label="Lineup">
          {event.lineup.map((row, index) => (
            <li key={index}>
              <strong>{row.label}</strong>
              {row.start !== undefined && (
                <time dateTime={new Date(row.start).toISOString()}>
                  {clock.format(row.start)}
                </time>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="vrdexHint" data-id="vrdex-lineup">
          The organizer hasn’t posted a lineup.
        </p>
      )}
    </section>
  );
}

export function Vrdex({ close }: { close: () => void }) {
  const [kind, open] = useState<VrdexKind | "sets">("event");
  const [text, type] = useState("");
  const [pending, busy] = useState(false);
  const [result, preview] = useState<Result>();
  const [saved, remember] = useState<VrdexProfile | null>(getVrdexProfile);
  const [pictures, picturePref] = useState(showVrdexPictures);
  const [error, explain] = useState("");
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const profile = kind === "person";
  const person = result?.kind === "person" ? result.person : undefined;
  const selected =
    person && saved?.id === person.id && saved.slug === person.slug;

  function reset(value: string) {
    request.current++;
    type(value);
    busy(false);
    preview(undefined);
    explain("");
  }
  function fail(message: string) {
    preview(undefined);
    explain(message);
  }
  async function find() {
    if (kind === "sets") return;
    const target = parseVrdexInput(kind, text);
    const serial = ++request.current;
    preview(undefined);
    explain("");
    if (!target) {
      fail(
        profile
          ? "Paste a public profile link like vrdex.net/your-name."
          : "Paste a link like vrdex.net/club/events/event-name or enter the event ID.",
      );
      return;
    }
    busy(true);
    try {
      const raw = await send<unknown>("vrdex", { kind, slug: target.slug });
      if (serial !== request.current) return;
      if (profile) {
        const person = parseVrdexPerson(raw, target.slug);
        if (!person) fail("No public DJ profile found at this link.");
        else if (saved?.slug === person.slug && saved.id !== person.id)
          fail(
            "This link now belongs to a different profile. Remove the old link before choosing a new one.",
          );
        else preview({ kind, person });
      } else {
        const event = parseVrdexEvent(raw, target);
        if (event) preview({ kind, event });
        else
          fail(
            "No matching public event found. Check the event and club in the link.",
          );
      }
    } catch (e) {
      if (serial === request.current) fail(unavailable(kind, e));
    } finally {
      if (serial === request.current) busy(false);
    }
  }
  function save(next: VrdexProfile | null) {
    try {
      storeVrdexProfile(next);
      remember(next);
      explain("");
      if (!next) reset("");
    } catch {
      explain("Couldn’t save your profile choice on this computer.");
    }
  }
  function show(on: boolean) {
    try {
      storeVrdexPictures(on);
      picturePref(on);
    } catch {
      explain("Couldn’t save your picture preference.");
    }
  }

  const remove = (
    <button data-id="vrdex-remove" className="bare" onClick={() => save(null)}>
      Remove link
    </button>
  );
  return (
    <Pop
      title="VRDex"
      close={close}
      heading={
        <>
          <h2>VRDex</h2>
          <div
            className="roomTabs vrdexTabs"
            role="group"
            aria-label="VRDex views"
          >
            {(["event", "sets", "person"] as const).map((tab) => (
              <button
                type="button"
                key={tab}
                data-id={"vrdex-" + tab}
                aria-pressed={kind === tab}
                onClick={() => {
                  if (kind !== tab) {
                    reset(tab === "person" ? (saved?.slug ?? "") : "");
                    open(tab);
                  }
                }}
              >
                <Icon
                  name={
                    tab === "event"
                      ? "playlist"
                      : tab === "sets"
                        ? "link"
                        : "people"
                  }
                />
                {tab === "event"
                  ? "Event lineup"
                  : tab === "sets"
                    ? "My sets"
                    : "Room profile"}
              </button>
            ))}
          </div>
        </>
      }
    >
      <section className="vrdexBox">
        {kind === "sets" ? (
          <VrdexSets saved={saved} />
        ) : (
          <>
            <form
              className="vrdexLookup"
              onSubmit={(e) => {
                e.preventDefault();
                void find();
              }}
            >
              <label>
                {profile ? "Public profile link or handle" : "Event link or ID"}
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-id="vrdex-input"
                  maxLength={320}
                  placeholder={
                    profile
                      ? "vrdex.net/your-name"
                      : "vrdex.net/club/events/event-name"
                  }
                  value={text}
                  onChange={(e) => reset(e.target.value)}
                />
              </label>
              <button
                className="primary"
                type="submit"
                data-id="vrdex-find"
                disabled={pending || !text.trim()}
              >
                <Icon name="search" />
                {pending ? "Looking…" : profile ? "Find profile" : "Find event"}
              </button>
            </form>
            {error && (
              <p className="bad" data-id="vrdex-error" role="alert">
                {error}
              </p>
            )}
            {result?.kind === "event" && (
              <EventCard
                key={result.event.id}
                event={result.event}
                changed={fail}
              />
            )}
            {!profile && !result && !error && (
              <p className="vrdexHint">
                Look up a public lineup and copy existing player links. This
                won’t start a broadcast.
              </p>
            )}
            {person && (
              <section className="vrdexIdentity" data-id="vrdex-result">
                <div className="vrdexImage">
                  {pictures ? (
                    <Picture person={person} />
                  ) : (
                    <Initials name={person.displayName} />
                  )}
                </div>
                <div data-id={selected ? "vrdex-saved" : undefined}>
                  <h3>{person.displayName}</h3>
                  <small>
                    {selected && <span className="accent">Selected · </span>}
                    vrdex.net/{person.slug}
                  </small>
                </div>
                {selected ? (
                  remove
                ) : (
                  <button
                    data-id="vrdex-use"
                    onClick={() => save({ slug: person.slug, id: person.id })}
                  >
                    {saved ? "Replace link" : "Use in rooms"}
                  </button>
                )}
              </section>
            )}
            {profile && (
              <>
                <p className="vrdexHint">
                  Choose your own public profile. Links are unverified. Changes
                  apply the next time you join a room. Uncheck Share when
                  joining to keep your link private.
                </p>
                {saved && !selected && (
                  <div className="vrdexSaved" data-id="vrdex-saved">
                    <div>
                      <strong>Selected for rooms</strong>
                      <small>vrdex.net/{saved.slug}</small>
                    </div>
                    {remove}
                  </div>
                )}
                <label className="check vrdexPictures">
                  <input
                    data-id="vrdex-pictures"
                    type="checkbox"
                    checked={pictures}
                    onChange={(e) => show(e.target.checked)}
                  />
                  <span>
                    <strong>Show profile pictures</strong>
                    <small>
                      Load public pictures from VRDex here and in rooms. Leave
                      off for initials.
                    </small>
                  </span>
                </label>
              </>
            )}
          </>
        )}
        <div className="roomButtons">
          {result?.kind === "event" && (
            <button
              className="bare vrdexClear"
              data-id="vrdex-clear"
              onClick={() => reset("")}
            >
              Clear event
            </button>
          )}
          <button onClick={close} data-id="vrdex-done">
            Done
          </button>
        </div>
      </section>
    </Pop>
  );
}
