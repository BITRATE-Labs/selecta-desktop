import { RoomToast } from "../../src/room-toast";
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Bubbles } from "../../src/bubbles";
import { NameStep } from "../../src/name-step";
import {
  outside,
  reactionKinds,
  readRoom,
  type Feed,
  type ReactionKind,
} from "../../src/shell-rules";
import "../../src/welcome.css";
import {
  deskInvite,
  roomLink,
  pastedCode,
  linkedRoom,
  resolvePublic,
  listenerLink,
} from "../../src/room-link";
import { Cursors } from "./spectator";
import { Ear } from "./ear";
import { invite, lookupRoom, publicRooms, type PublicRoom } from "./relay";
import {
  listenerModule,
  Listening,
  unsupported,
  type RoomView,
  type Status,
} from "./room";
import "./web.css";
import { activate } from "../../src/analytics-runtime";
import { RadioAnalytics, AnalyticsPreferences } from "../../src/analytics-ui";

import { rememberSimple, simpleWanted } from "../../src/heard";
import { ListenWaves } from "../../src/listen-waves";
import { now as clock } from "../../src/transport-view";
import {
  audible,
  follow,
  radioFrame,
  songOf,
  type Mix,
  type RadioFrame,
} from "./radio";
import { PeakHistory, RadioIcon, RadioVolume, Tracks } from "./radio-player";
const reactionNames: Record<ReactionKind, string> = {
  fire: "Fire",
  hands: "Hands up",
  heart: "Heart",
  wow: "Wow",
  laugh: "Laugh",
  wave: "Wave",
};

// Why this page can't join a listed room, from the room crate's own check.
let checker: Promise<Ear> | undefined;
const problems = (rooms: PublicRoom[]) =>
  (checker ??= listenerModule().then(
    (m) => new Ear(m, crypto.getRandomValues(new Uint8Array(32))),
  )).then((ear) =>
    rooms.map((r) =>
      new TextDecoder().decode(
        ear.problem(new TextEncoder().encode(r.network)),
      ),
    ),
  );

type Listed = PublicRoom & { problem: string };
function Home({ join }: { join: (code: string, name?: string) => void }) {
  const [code, setCode] = useState("");
  const [target, select] = useState(() => linkedRoom(location.hash));
  useEffect(() => {
    const changed = () => select(linkedRoom(location.hash));
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const [chosen, choose] = useState<{ target: string; room: Listed }>();
  const [rooms, setRooms] = useState<Listed[] | null | undefined>();
  useEffect(() => {
    if (chosen && chosen.target === target) return;
    let live = true;
    const load = async () => {
      const short = target?.length === 6;
      const single = short ? await lookupRoom(target) : undefined;
      const list = short
        ? single === null
          ? null
          : single
            ? [single]
            : []
        : await publicRooms();
      const why = list ? await problems(list).catch(() => []) : [];
      if (!live) return;
      const rows =
        list?.map((r, i) => ({ ...r, problem: why[i] ?? "" })) ?? null;
      setRooms(rows);
      const linked = resolvePublic(rows ?? [], target);
      if (target && linked && !linked.problem) choose({ target, room: linked });
    };
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 10000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [chosen, target]);
  const match =
    chosen && chosen.target === target
      ? chosen.room
      : resolvePublic(rooms ?? [], target);
  if (target) {
    const back = () => {
      history.replaceState(null, "", location.pathname);
      choose(undefined);
      select(undefined);
    };
    if (match && !match.problem)
      return (
        <Room
          key={target}
          code={invite(match)}
          name={match.name}
          leave={back}
        />
      );
    return (
      <main className="home">
        <p role="status">
          {rooms === undefined
            ? "Looking for the room…"
            : rooms === null
              ? "Public rooms are unavailable right now."
              : match
                ? match.problem
                : "Room unavailable. Check the code or ask for a new link."}
        </p>
        <button onClick={back}>All rooms</button>
        {match && match.problem.includes("Reload") && (
          <button onClick={() => location.reload()}>Reload</button>
        )}
      </main>
    );
  }
  return (
    <main className="home">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const entry = pastedCode(code).trim();
          if (/^[a-z0-9]{6}$/i.test(entry))
            location.hash = "listen=" + entry.toUpperCase();
          else if (entry) join(entry);
        }}
      >
        <input
          className="headline"
          aria-label="Room code"
          placeholder="Room code"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(pastedCode(e.target.value))}
        />
        <button disabled={!code.trim()}>Listen</button>
      </form>
      <section aria-labelledby="public-rooms">
        <h2 id="public-rooms">Public rooms</h2>
        {rooms === undefined ? (
          <p className="quiet">Looking for rooms…</p>
        ) : rooms === null ? (
          <p className="quiet" role="alert">
            Public rooms are unavailable right now.
          </p>
        ) : rooms.length === 0 ? (
          <p className="quiet">No public rooms right now.</p>
        ) : (
          <ul className="rooms" data-id="public-room-list">
            {rooms.map((r) => (
              <li key={r.room} data-room={r.name}>
                <span>
                  <strong>{r.name}</strong>
                  <span className="quiet">
                    {r.dj}
                    {r.dj && " · "}
                    {r.listeners === 1
                      ? "1 listening"
                      : r.listeners + " listening"}
                  </span>
                  {r.problem && <small>{r.problem}</small>}
                </span>
                <a
                  href={roomLink(r.room, location.origin)}
                  aria-label={"Open decks for " + r.name}
                >
                  Decks
                </a>
                <a
                  href={listenerLink(r.room, location.origin)}
                  aria-label={"Listener link for " + r.name}
                  title="Copy or share this listener link"
                >
                  Radio link
                </a>
                <button
                  disabled={!!r.problem}
                  aria-label={"Listen to " + r.name}
                  onClick={() => join(invite(r), r.name)}
                >
                  Listen
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Footer />
    </main>
  );
}

function Footer() {
  return (
    <>
      {" "}
      <footer className="appLinks ctas">
        <a href="/app" data-id="practice">
          <RadioIcon name="decks" />
          Open DJ app
          <RadioIcon name="arrow" />
        </a>
        <a href="/download" className="desktopLink">
          <RadioIcon name="windows" />
          Download for Windows
          <RadioIcon name="download" />
        </a>
      </footer>
      <AnalyticsPreferences />
    </>
  );
}

const askText = {
  idle: "",
  pending: "Waiting for the host",
  declined: "The host said not now",
  accepted: "",
};

// What the person asked for before they had a name. It runs once the room
// knows the name.
type Pending = { name: string; then: (l: Listening) => void };

function Room({
  code,
  name,
  leave,
}: {
  code: string;
  name?: string;
  leave: () => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [frame, setFrame] = useState<RadioFrame>();
  const mix = useRef<Mix>(undefined);
  const [simple, setSimple] = useState(() => simpleWanted());
  const [volume, setVolume] = useState(0.5);
  const [locked, setLocked] = useState(false);
  const [feed, setFeed] = useState<Feed>(outside);
  const [gate, setGate] = useState<{ reason: string; then: Pending["then"] }>();
  const [asking, setAsking] = useState(false);
  const [taking, setTaking] = useState("");
  const [notice, setNotice] = useState("");
  const room = useRef<Listening | null>(null);
  // The last live view stays on screen through a rejoin.
  const shown = useRef<RoomView | null>(null);
  const feedRef = useRef<Feed>(outside);
  const seenNotices = useRef(0);
  const pending = useRef<Pending | null>(null);
  const bubbles = useRef(new Set<(r: { kind: string }) => void>());
  const [listen] = useState(() => (show: (r: { kind: string }) => void) => {
    bubbles.current.add(show);
    return () => void bubbles.current.delete(show);
  });
  useEffect(() => () => room.current?.stop(), []);
  useEffect(() => {
    if (room.current) room.current.gain.gain.value = volume;
  }, [volume]);
  // The room's answers are short-lived; the request state stays on screen.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  const onStatus = (s: Status) => {
    setStatus(s);
    const now = performance.now();
    setFrame((previous) =>
      s.kind === "listening"
        ? radioFrame(previous, s.view.decks, s.peak, now)
        : undefined,
    );
    if (s.kind !== "listening") return;
    const late = Math.min(0.5, room.current?.ctx.outputLatency || 0);
    mix.current = follow(mix.current, s.view, clock() + late * 1000);
    shown.current = s.view;
    const { feed: next, bubbles: fresh } = readRoom(feedRef.current, {
      role: s.view.role,
      group: s.view.group,
    });
    fresh.forEach((b) => bubbles.current.forEach((show) => show(b)));
    if (JSON.stringify(next) !== JSON.stringify(feedRef.current)) {
      feedRef.current = next;
      setFeed(next);
    }
    if (next.queued || next.ask !== "pending") setAsking(false);
    if (s.view.notices > seenNotices.current) {
      seenNotices.current = s.view.notices;
      setNotice(s.view.notice);
      // A refused request comes back as a notice, never in the list.
      if (!next.queued) setAsking(false);
    }
    const p = pending.current;
    if (p && next.name === p.name && room.current) {
      pending.current = null;
      p.then(room.current);
    }
  };

  const start = () => {
    setNotice("");
    feedRef.current = outside;
    setFeed(outside);
    shown.current = null;
    mix.current = undefined;
    const check =
      location.hash.startsWith("#check") && !linkedRoom(location.hash);
    // The audio checks (web/check-audio.mjs, web/check-relay.mjs) collect
    // mixer digests here.
    const hook = window as {
      selectaCheck?: (m: unknown, ctx: AudioContext) => void;
      selectaSilence?: (from: number, to: number) => void;
      selectaQuiet?: (at: number) => void;
      selectaDrop?: () => void;
    };
    const l = new Listening(code, onStatus, {
      proofs: check ? (m) => hook.selectaCheck?.(m, l.ctx) : undefined,
      silence: check ? (a, b) => hook.selectaSilence?.(a, b) : undefined,
      // Wall time when the output last fell silent (a hand-over's gap).
      quiet: check
        ? (at) =>
            hook.selectaQuiet?.(Date.now() - (l.ctx.currentTime - at) * 1000)
        : undefined,
      replayAll: location.hash.includes("replay-all"),
      acted: (problem) => {
        if (problem) {
          setNotice(problem);
          setAsking(false);
        }
      },
    });
    if (check) hook.selectaDrop = () => l.interrupt();
    l.gain.gain.value = volume;
    room.current = l;
    const sync = () => {
      if (room.current === l) setLocked(l.ctx.state === "suspended");
    };
    l.ctx.onstatechange = sync;
    sync();
    l.start().catch((e) => l.stop("error", String(e?.message ?? e)));
  };

  const launch = useRef(start);
  useEffect(() => {
    if (!linkedRoom(location.hash)) return;
    const timer = setTimeout(() => launch.current(), 0);
    return () => clearTimeout(timer);
  }, []);
  // Listening needs no name. Reacting and asking to play do; the room fixes
  // a name at join, so the page rejoins with it and then does the action.
  const withName = (reason: string, then: Pending["then"]) => {
    if (feed.name) return room.current && then(room.current);
    setGate({ reason, then });
  };
  const react = (kind: ReactionKind) =>
    withName("Choose a name before you react.", (l) => l.react(kind));
  const request = () =>
    withName("Choose a name before you ask to play.", (l) => {
      setAsking(true);
      setNotice("");
      l.request();
    });

  // Accepted as a DJ: the desk takes this person's place in the room and
  // the desktop UI replaces this view, in this page.
  const dj = ["member", "moderator", "owner"].includes(feed.access);
  useEffect(() => {
    const l = room.current;
    if (!dj || !l || taking) return;
    setTaking("Opening the decks…");
    import("./promote")
      .then(({ promote }) =>
        promote(
          () => l.handOver(),
          feed.name,
          () => {
            l.stop();
            root.unmount();
          },
        ),
      )
      .catch((e) => setTaking(String(e?.message ?? e)));
  }, [dj, taking, feed.name]);

  const short = code
    .replace(/[^0-9a-z]/gi, "")
    .slice(0, 4)
    .toUpperCase();
  const title =
    feed.settings?.listing ??
    name ??
    (code.includes("/") ? "Local room" : "Room " + short);
  useEffect(() => {
    const old = document.title;
    document.title = title + " | Selecta";
    return () => {
      document.title = old;
    };
  }, [title]);
  const view = status?.kind === "listening" ? status.view : shown.current;
  const stopped = status?.kind === "stopped" ? status : null;
  const listener = feed.access === "listener";
  const others = feed.count - feed.names.length;
  const ask = asking && feed.ask !== "declined" ? "pending" : feed.ask;
  return (
    <main className={simple ? "room simple" : "room"}>
      <RadioAnalytics status={status} audible={volume > 0 && !locked} />
      {status?.kind === "listening" && view && (
        <RoomToast room={view} hidden={!!notice} />
      )}
      <header>
        <div className="brand">
          <img src="/selecta.svg" alt="" width={33} height={28} />
          Selecta <span>Radio</span>
        </div>
        <button className="leave" onClick={leave}>
          <RadioIcon name="exit" /> Leave
        </button>
      </header>
      <div className="player">
        <div className="hero">
          {status && !stopped && (
            <p className={"state " + status.kind} aria-live="polite">
              <i />
              {describe(status, frame)}
            </p>
          )}
          <h1>{title}</h1>
          {view && !stopped && status?.kind === "listening" && (
            <div className="who">
              <RadioIcon name="people" />
              {view.people.length + (view.people.length === 1 ? " DJ" : " DJs")}
              <b>·</b>
              <RadioIcon name="phones" />
              <span data-id="audience-count">
                {feed.count ? feed.count + " listening" : "No one listening"}
              </span>
            </div>
          )}
          {!simple && frame && <PeakHistory history={frame.history} />}
          {!status ? (
            <button className="start" onClick={start}>
              Start listening
            </button>
          ) : stopped ? (
            <section className="stopped" role="alert">
              <p className={"state stopped " + stopped.stop}>
                {stopped.message}
              </p>
              <div className="actions">
                {stopped.stop === "outdated" ? (
                  <button onClick={() => location.reload()}>Reload</button>
                ) : (
                  <button onClick={start}>Try again</button>
                )}
                <button className="plain" onClick={leave}>
                  Back to rooms
                </button>
              </div>
            </section>
          ) : (
            <>
              {locked && (
                <button
                  className="start"
                  onClick={() => void room.current?.ctx.resume()}
                >
                  Enable sound
                </button>
              )}
              <RadioVolume volume={volume} change={setVolume} />
            </>
          )}
        </div>
        {status && !stopped && (simple || view) && (
          <>
            <div className="stage">
              {simple ? (
                <ListenWaves
                  read={(t) => audible(mix.current, t)}
                  song={(id) => songOf(shown.current?.decks ?? [], id)}
                  picture={(id) => room.current!.picture(id)}
                />
              ) : (
                <Tracks decks={view!.decks} frame={frame} />
              )}
              <Bubbles listen={listen} />
            </div>
            <div className="viewChoice">
              <button
                data-id={simple ? "dj-view" : "simple-view"}
                onClick={() => {
                  rememberSimple(!simple);
                  setSimple(!simple);
                }}
              >
                {simple ? "Show DJ view" : "Show simple view"}
              </button>
            </div>
          </>
        )}
      </div>
      {view && !stopped && status?.kind === "listening" && (
        <section className="audience" aria-label="People and reactions">
          <div className="radioActions">
            {feed.settings?.reactions && (
              <div
                className="reactionPicker buttons"
                role="group"
                aria-label="React"
              >
                {(Object.keys(reactionKinds) as ReactionKind[]).map((k) => (
                  <button
                    key={k}
                    data-id={"react-" + k}
                    aria-label={reactionNames[k]}
                    onClick={() => react(k)}
                  >
                    {reactionKinds[k]}
                  </button>
                ))}
              </div>
            )}
            {feed.settings && !feed.settings.reactions && (
              <p className="quiet">The host turned reactions off.</p>
            )}
            {listener && feed.settings?.requests && (
              <div className="playAsk">
                {askText[ask] && <span>{askText[ask]}</span>}
                {(ask === "idle" || ask === "declined") && (
                  <button
                    className="request"
                    data-id="request-play"
                    onClick={request}
                  >
                    <RadioIcon name="decks" />
                    {ask === "declined" ? "Ask again" : "Request to play"}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="people">
            <p>
              {view.people.length
                ? "DJs: " + view.people.map((p) => p.name || "DJ").join(", ")
                : "No DJs connected."}
            </p>
            {!!feed.names.length && (
              <p data-id="audience-names">
                Listening: {feed.names.join(", ")}
                {others > 0 &&
                  " and " + others + (others === 1 ? " other" : " others")}
              </p>
            )}
          </div>
          {!simple && !!view.pointers?.length && (
            <Cursors points={view.pointers} />
          )}
          {dj && (
            <p className="accepted" data-id="accepted">
              You’re in. {taking}
            </p>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
        </section>
      )}
      {gate && (
        <NameGate
          reason={gate.reason}
          close={() => setGate(undefined)}
          done={(chosen) => {
            pending.current = { name: chosen, then: gate.then };
            setGate(undefined);
            room.current?.rename(chosen);
          }}
        />
      )}
      <Footer />
    </main>
  );
}

// The desktop's welcome field in a page-sized dialog.
function NameGate({
  reason,
  done,
  close,
}: {
  reason: string;
  done: (name: string) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="nameGate"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <button className="plain close" onClick={close} aria-label="Close">
        Close
      </button>
      <NameStep
        lead={reason}
        hint="Everyone in the room sees this name."
        keep={false}
        done={done}
      />
    </dialog>
  );
}

function describe(s: Status, frame?: RadioFrame): string {
  switch (s.kind) {
    case "starting":
      return "Starting audio";
    case "connecting":
      return s.renaming
        ? "Adding your name"
        : s.attempt > 1
          ? "Connecting again"
          : "Connecting";
    case "reconnecting":
      return "Connection lost. Reconnecting";
    case "stopped":
      return s.message;
    case "listening":
      return frame?.channels.some((c) => c.label === "In mix")
        ? "Live"
        : "Connected";
  }
}

function App() {
  useEffect(() => activate("radio"), []);
  const problem = unsupported();
  const [room, setRoom] = useState<{ code: string; name?: string } | null>(
    null,
  );
  if (problem)
    return (
      <main className="home">
        <p className="state stopped">{problem}</p>
        <Footer />
      </main>
    );
  return room ? (
    <Room {...room} leave={() => setRoom(null)} />
  ) : (
    <Home join={(code, name) => setRoom({ code, name })} />
  );
}

const invitation = deskInvite(location.hash);
if (invitation) location.replace("/app#join=" + invitation);
const root = createRoot(document.getElementById("root")!);
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
