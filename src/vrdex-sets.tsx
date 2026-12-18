import { useEffect, useRef, useState } from "react";
import { send } from "./api";
import { Icon } from "./icons";
import { isVrdexSlug, type VrdexProfile } from "./vrdex-data";

type Gig = {
  id: string | null;
  slug: string;
  title: string;
  club: string | null;
  start: number;
};
type ProfileEvents = { id: string; name: string; events: Gig[] };
type Slot = {
  id: string;
  label: string;
  start: number;
  end: number | null;
  credits: (string | null)[];
  names: string[];
};
type Choices = {
  eventId: string;
  title: string | null;
  rows: Slot[];
  current: { id: string; expires: number } | null;
};

const date = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

function Observation({ expires }: { expires: number }) {
  const [live, show] = useState(() => Date.now() < expires);
  useEffect(() => {
    const refresh = () => show(Date.now() < expires);
    const id = window.setTimeout(
      () => show(false),
      Math.max(0, expires - Date.now()),
    );
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [expires]);
  return live ? (
    <span className="vrdexAir" data-id="vrdex-air">
      On air
    </span>
  ) : null;
}

// No lookup on open. Even a matching room profile is only a suggestion
// until the DJ explicitly asks the separate sandbox to look it up.
export function VrdexSets({ saved }: { saved: VrdexProfile | null }) {
  const [handle, type] = useState(saved?.slug ?? "");
  const [gigs, list] = useState<ProfileEvents>();
  const [gig, choose] = useState<Gig>();
  const [slots, show] = useState<Choices>();
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  const [opened, confirm] = useState("");
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const slug = handle
    .trim()
    .toLowerCase()
    .replace(/^(https:\/\/)?sandbox\.vrdex\.net\//, "")
    .replace(/\/$/, "");
  function reset() {
    request.current++;
    fail("");
    pending(false);
    confirm("");
    choose(undefined);
    show(undefined);
  }
  async function lookup(event?: Gig, slot?: Slot) {
    if (busy) return;
    const token = ++request.current;
    fail("");
    confirm("");
    pending(true);
    choose(event);
    if (!slot) show(undefined);
    if (!event) list(undefined);
    const args = {
      slug,
      profileId: gigs?.id ?? (saved?.slug === slug ? saved.id : null),
    };
    try {
      if (event && gigs) {
        if (slot && slots) {
          const link = await send<string>("vrdex_sets", {
            op: "review",
            ...args,
            event: event.slug,
            eventId: slots.eventId,
            setId: slot.id,
            credits: slot.credits,
          });
          if (token === request.current) confirm(link);
        } else {
          const result = await send<Choices>("vrdex_sets", {
            op: "sets",
            ...args,
            event: event.slug,
            eventId: event.id,
          });
          if (token === request.current) show(result);
        }
      } else {
        const result = await send<ProfileEvents>("vrdex_sets", {
          op: "events",
          ...args,
        });
        if (token === request.current) list(result);
      }
    } catch (e) {
      if (token === request.current) {
        show(undefined);
        fail(String(e).split("\n")[0].slice(0, 180));
      }
    } finally {
      if (token === request.current) pending(false);
    }
  }
  return (
    <>
      <form
        className="vrdexLookup"
        onSubmit={(e) => {
          e.preventDefault();
          if (isVrdexSlug(slug)) void lookup();
        }}
      >
        <label>
          Public DJ handle · VRDex sandbox
          <input
            autoComplete="off"
            spellCheck={false}
            maxLength={130}
            placeholder="your-name"
            value={handle}
            onChange={(e) => {
              reset();
              list(undefined);
              type(e.target.value);
            }}
            data-id="vrdex-handle"
          />
        </label>
        <button
          className="primary"
          data-id="vrdex-gigs"
          disabled={busy || !isVrdexSlug(slug)}
          type="submit"
        >
          <Icon name="search" />
          Find sets
        </button>
      </form>
      {!gigs && !error && !busy && (
        <p className="vrdexHint">
          Pick a public set to review a recording on the test site. Your audio
          and tracklist stay on this computer.
        </p>
      )}
      {gigs && (
        <section className="vrdexEvent" data-id="vrdex-gigs-result">
          <div className="vrdexSummary">
            <div>
              <h3>{gig ? slots?.title || gig.title : gigs.name}</h3>
              <small>
                {gig ? gigs.name + " · " : ""}
                {gig?.club ?? "Public events"} · Local time
              </small>
            </div>
            {gig && (
              <button
                onClick={reset}
                data-id="vrdex-all-events"
                disabled={busy}
              >
                All events
              </button>
            )}
          </div>
          {!gig &&
            (gigs.events.length ? (
              <ol aria-label="Public events">
                {gigs.events.map((row) => (
                  <li key={row.slug}>
                    <div>
                      <strong>{row.title}</strong>
                      <small>
                        {row.club && row.club + " · "}
                        {date.format(row.start)}
                      </small>
                    </div>
                    <button
                      data-id={"vrdex-gig-" + row.slug}
                      onClick={() => void lookup(row)}
                    >
                      View sets <Icon name="arrow" />
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="vrdexHint">
                No scheduled events with confirmed times.
              </p>
            ))}
          {gig &&
            slots &&
            (slots.rows.length ? (
              <ol aria-label="Your sets" data-id="vrdex-slots">
                {slots.rows.map((row) => (
                  <li className="vrdexSlot" key={row.id}>
                    <div>
                      <time>
                        {date.format(row.start)}
                        {row.end && " – " + clock.format(row.end)}
                      </time>
                      {slots.current?.id === row.id && (
                        <Observation
                          key={slots.current.expires}
                          expires={slots.current.expires}
                        />
                      )}
                      <strong>{row.label}</strong>
                      {row.names.some((name) => !row.label.includes(name)) && (
                        <small>{row.names.join(" · ")}</small>
                      )}
                    </div>
                    <button
                      disabled={busy}
                      onClick={() => void lookup(gig, row)}
                      data-id={"vrdex-review-" + row.id}
                    >
                      <Icon name="link" />
                      Review on VRDex
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="vrdexHint">
                No confirmed sets credit this profile yet.
              </p>
            ))}
          {gig && (
            <div className="vrdexSetHelp">
              <small>
                Open the set page to review a recording link or paste your
                tracklist. Nothing is published here.
              </small>
              <button
                className="bare"
                data-id="vrdex-refresh"
                disabled={busy}
                onClick={() => void lookup(gig)}
              >
                Refresh
              </button>
            </div>
          )}
        </section>
      )}
      {busy && (
        <p role="status" className="vrdexHint">
          Checking the public lineup…
        </p>
      )}
      {error && (
        <p role="alert" data-id="vrdex-set-error" className="bad">
          {error}
        </p>
      )}
      {opened && (
        <p role="status" className="vrdexHint" data-id="vrdex-opened">
          {opened}
        </p>
      )}
    </>
  );
}
