import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { publicRooms, RELAY, type PublicRoom } from "./relay";
import { Listening, unsupported, type Status } from "./room";
import "./web.css";

const deckName = "ABCD";

function Home({ join }: { join: (code: string, name?: string) => void }) {
  const [code, setCode] = useState("");
  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => publicRooms().then((r) => live && setRooms(r));
    load();
    const t = setInterval(load, 15000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return (
    <main className="home">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) join(code.trim());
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
          onChange={(e) => setCode(e.target.value)}
        />
        <button disabled={!code.trim()}>Listen</button>
      </form>
      <section>
        <h2>Public rooms</h2>
        {rooms === null ? (
          <p className="quiet">Looking…</p>
        ) : rooms.length === 0 ? (
          <p className="quiet">No public rooms right now.</p>
        ) : (
          <ul className="rooms">
            {rooms.map((r) => (
              <li key={r.code}>
                <button onClick={() => join(r.code, r.name)}>
                  <span>{r.name}</span>
                  <span className="quiet">{r.djs.join(", ")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Privacy />
    </main>
  );
}

function Privacy() {
  return (
    <p className="privacy">
      This page connects only to this site and to the Selecta room relay at{" "}
      {RELAY}. Room audio and track titles arrive encrypted and are decoded in
      your browser. Nothing is uploaded, there are no analytics, and nothing is
      stored after you close the tab.
    </p>
  );
}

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
  const [volume, setVolume] = useState(0.8);
  const room = useRef<Listening | null>(null);
  useEffect(() => () => room.current?.stop(), []);
  useEffect(() => {
    if (room.current) room.current.gain.gain.value = volume;
  }, [volume]);
  const start = () => {
    const check = location.hash === "#check";
    // The audio check (web/check-audio.mjs) collects mixer digests here.
    const hook = window as {
      selectaCheck?: (m: unknown, ctx: AudioContext) => void;
      selectaDrop?: () => void;
    };
    const l = new Listening(
      code,
      setStatus,
      check ? (m) => hook.selectaCheck?.(m, l.ctx) : undefined,
    );
    if (check) hook.selectaDrop = () => l.interrupt();
    l.gain.gain.value = volume;
    room.current = l;
    l.start().catch((e) => l.stop(String(e?.message ?? e)));
  };
  const short = code
    .replace(/[^0-9a-z]/gi, "")
    .slice(0, 4)
    .toUpperCase();
  const title = name ?? (code.includes("/") ? "Local room" : "Room " + short);
  const view = status?.kind === "listening" ? status.view : null;
  const playing =
    view?.decks.map((d, i) => ({ ...d, i })).filter((d) => d.title) ?? [];
  return (
    <main className="room">
      <header>
        <h1>{title}</h1>
        <button className="plain" onClick={leave}>
          Leave
        </button>
      </header>
      {!status ? (
        <button className="start" onClick={start}>
          Start listening
        </button>
      ) : (
        <>
          <p className={"state " + status.kind}>{describe(status)}</p>
          {view && (
            <>
              <ul className="decks">
                {playing.length === 0 && (
                  <li className="quiet">No tracks loaded yet.</li>
                )}
                {playing.map((d) => (
                  <li
                    key={d.i}
                    className={d.playing && d.level > 0.001 ? "live" : ""}
                  >
                    <span className="deck">{deckName[d.i]}</span>
                    <span className="track">
                      {d.title}
                      {d.artist && <span className="quiet"> {d.artist}</span>}
                    </span>
                    <span className="quiet">{d.dj ?? ""}</span>
                  </li>
                ))}
              </ul>
              <p className="quiet">
                {view.people.length
                  ? "In the room: " +
                    view.people.map((p) => p.name || "DJ").join(", ")
                  : ""}
              </p>
            </>
          )}
          <div className="controls">
            <meter
              min={0}
              max={1}
              value={status.kind === "listening" ? status.peak : 0}
              aria-label="Master level"
            />
            <label>
              Volume
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => setVolume(+e.target.value)}
              />
            </label>
          </div>
        </>
      )}
      <Privacy />
    </main>
  );
}

function describe(s: Status): string {
  switch (s.kind) {
    case "starting":
      return "Starting audio";
    case "connecting":
      return s.attempt > 1 ? "Connecting again" : "Connecting";
    case "reconnecting":
      return "Connection dropped. Reconnecting";
    case "stopped":
      return s.message;
    case "listening":
      if (s.view.phase !== "live") return "Catching up";
      return s.view.decks.some((d) => d.playing && d.level > 0.001)
        ? "Live"
        : "Connected. Nothing playing";
  }
}

function App() {
  const problem = unsupported();
  // A code is the room key. Never put it in the URL, where it would reach logs.
  const [room, setRoom] = useState<{ code: string; name?: string } | null>(
    null,
  );
  if (problem)
    return (
      <main className="home">
        <p className="state stopped">{problem}</p>
        <Privacy />
      </main>
    );
  return room ? (
    <Room {...room} leave={() => setRoom(null)} />
  ) : (
    <Home join={(code, name) => setRoom({ code, name })} />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
