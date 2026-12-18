// The B2B welcome: one large name field, then start, join or listen.
import { useEffect, useState, type CSSProperties } from "react";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { djName, nameLimit } from "./shell-rules";
import { listPublicRooms, type Listing } from "./public-rooms";
import type { PublicRoom } from "./api";
import "./welcome.css";

// The same name the room code has always sent with "room" and "join".
export function savedName() {
  try {
    return localStorage.getItem("selecta-room-name") || "";
  } catch {
    return "";
  }
}
export function saveName(name: string) {
  try {
    localStorage.setItem("selecta-room-name", name);
  } catch {
    /* optional */
  }
}

export function NameStep({
  lead,
  done,
  skip,
  back,
}: {
  lead: string;
  done: (name: string) => void;
  skip?: () => void;
  back?: () => void;
}) {
  const [value, type] = useState(savedName);
  const name = djName(value);
  // Pop opens its dialog after this mounts. Focus once the dialog has settled.
  useEffect(() => {
    const t = window.setTimeout(() =>
      document.querySelector<HTMLInputElement>(".welcomeName")?.focus(),
    );
    return () => window.clearTimeout(t);
  }, []);
  return (
    <form
      className="welcome"
      onKeyDown={(e) => {
        // Return to the previous step instead of closing the room dialog.
        if (e.key === "Escape" && back) {
          e.preventDefault();
          back();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!name) return;
        saveName(name);
        done(name);
      }}
    >
      <p id="welcome-lead">{lead}</p>
      <input
        className="welcomeName"
        data-id="welcome-name"
        aria-label="DJ name"
        aria-describedby="welcome-lead welcome-hint"
        placeholder="Your DJ name"
        autoComplete="nickname"
        spellCheck={false}
        maxLength={nameLimit}
        value={value}
        style={{ "--chars": Math.max(value.length, 9) } as CSSProperties}
        onChange={(e) => type(e.target.value)}
      />
      <p id="welcome-hint">Other DJs see this name.</p>
      <div className="welcomeActions">
        {skip && (
          <button type="button" className="bare" onClick={skip}>
            Just listen
          </button>
        )}
        <button className="primary" type="submit" disabled={!name}>
          Continue
        </button>
      </div>
    </form>
  );
}

// Asked the first time someone without a name starts, requests or reacts.
export function NameGate({
  reason,
  done,
  close,
}: {
  reason: string;
  done: (name: string) => void;
  close: () => void;
}) {
  return (
    <Pop title="DJ name" close={close}>
      <NameStep lead={reason} done={done} />
    </Pop>
  );
}

export function StartOptions({
  value,
  change,
  disabled,
}: {
  value: Listing;
  change: (next: Listing) => void;
  disabled: boolean;
}) {
  const check = (key: "listed" | "requests" | "reactions", label: string) => (
    <label className="check">
      <input
        type="checkbox"
        data-id={"start-" + key}
        disabled={disabled}
        checked={value[key]}
        onChange={(e) => change({ ...value, [key]: e.target.checked })}
      />
      {label}
    </label>
  );
  return (
    <fieldset className="startOptions" disabled={disabled}>
      <label>
        Room name
        <input
          data-id="room-title"
          placeholder="Optional"
          maxLength={40}
          value={value.name}
          onChange={(e) => change({ ...value, name: e.target.value })}
        />
      </label>
      {check("listed", "List publicly")}
      {check("requests", "Allow requests to play")}
      {check("reactions", "Allow reactions")}
    </fieldset>
  );
}

// Mounted only on the B2B dialog's second step, so the list loads when someone
// asks for rooms: never at app start and never behind the name step. It
// refreshes every 10 seconds while it is on screen.
export function PublicRooms({
  join,
  busy,
}: {
  join: (room: PublicRoom) => void;
  busy: boolean;
}) {
  const [rooms, load] = useState<PublicRoom[]>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      listPublicRooms().then(
        (list) => {
          if (!live) return;
          load(list);
          fail(false);
        },
        () => live && fail(true),
      );
    void read();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, 10000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  return (
    <section className="publicRooms" aria-labelledby="public-rooms">
      <h3 id="public-rooms">Public rooms</h3>
      {failed && !rooms ? (
        <p role="alert">Public rooms are unavailable right now.</p>
      ) : !rooms ? (
        <p aria-live="polite">Looking for rooms…</p>
      ) : !rooms.length ? (
        <p>No public rooms right now</p>
      ) : (
        <ul data-id="public-room-list">
          {rooms.map((room) => (
            <li key={room.room} data-room={room.name}>
              <span>
                <strong>{room.name}</strong>
                {room.dj} ·{" "}
                {room.listeners === 1
                  ? "1 listening"
                  : room.listeners + " listening"}
                {room.problem && <small>{room.problem}</small>}
              </span>
              <button
                type="button"
                disabled={busy || !!room.problem}
                aria-label={"Join " + room.name}
                title={room.problem || undefined}
                onClick={() => join(room)}
              >
                <Icon name="people" size={15} />
                Join
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
