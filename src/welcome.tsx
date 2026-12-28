// The B2B welcome: one large name field, then start, join or listen.
import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { NameStep } from "./name-step";
import { listPublicRooms, type Listing } from "./public-rooms";
import { periodicCheck } from "./activity";
import type { PublicRoom } from "./api";
import "./welcome.css";

export { NameStep, saveName, savedName } from "./name-step";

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
  const check = (
    key:
      | "listed"
      | "requests"
      | "reactions"
      | "openControl"
      | "splitDecks"
      | "askLibrary"
      | "offerTheme",
    label: string,
  ) => (
    <label className="check">
      <input
        type="checkbox"
        data-id={"start-" + key}
        disabled={disabled}
        checked={!!value[key]}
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
      {check("splitDecks", "Assign decks to each DJ on join")}
      {check("openControl", "Let all DJs control every deck")}
      {check("offerTheme", "Offer my theme to guests")}
      {check("askLibrary", "Ask joining DJs to share their libraries")}
      {check("requests", "Allow requests to play")}
      {check("reactions", "Allow reactions")}
    </fieldset>
  );
}

// Mounted only on the B2B dialog's second step, so the list loads when someone
// asks for rooms: never at app start and never behind the name step. It
// refreshes every 10 seconds while the desk and the list are active.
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
    const stop = periodicCheck(10000, read, { visibleOnly: true });
    return () => {
      live = false;
      stop();
    };
  }, []);
  return (
    <section className="publicRooms" aria-labelledby="public-rooms">
      <h3 id="public-rooms">Public rooms</h3>
      {failed && !rooms ? (
        <p role="alert">Public rooms unavailable</p>
      ) : !rooms ? (
        <p aria-live="polite">Looking for rooms…</p>
      ) : !rooms.length ? (
        <p>No public rooms</p>
      ) : (
        <ul data-id="public-room-list">
          {rooms.map((room) => (
            <li key={room.room} data-room={room.name}>
              <span>
                <strong data-hint-clip>{room.name}</strong>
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
