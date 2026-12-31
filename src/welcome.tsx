// Browse and listen before choosing a DJ name.
import { useEffect, useState } from "react";
import { Empty } from "./empty";
import { RoomVisibility } from "./room-visibility";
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

import { DeckAllocation } from "./room-deck-options";
import { InviteFriends } from "./room-social";
export function StartOptions({
  showFriends,
  share,
  value,
  change,
  disabled,
}: {
  value: Listing;
  showFriends: boolean;
  share: (value: boolean) => void;
  change: (next: Listing) => void;
  disabled: boolean;
}) {
  const check = (
    key:
      | "requests"
      | "reactions"
      | "openControl"
      | "splitDecks"
      | "askLibrary"
      | "allowCursors"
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
      <RoomVisibility
        listed={value.listed}
        change={(listed) => change({ ...value, listed })}
      />
      {!value.listed && <InviteFriends checked={showFriends} change={share} />}
      {check("splitDecks", "Assign decks to each DJ on join")}
      {value.splitDecks && (
        <DeckAllocation
          prefix="start"
          value={value}
          change={(next) => change({ ...value, ...next })}
        />
      )}
      {check("openControl", "Let all DJs control every deck")}
      <details className="moreRoomSettings">
        <summary>Room options</summary>
        {check("allowCursors", "Allow room cursors")}
        {check("offerTheme", "Offer my theme to guests")}
        {check("askLibrary", "Ask joining DJs to share their libraries")}
        {check("requests", "Allow requests to play")}
        {check("reactions", "Allow reactions")}
      </details>
    </fieldset>
  );
}

// Refresh only while the discovery page is open and visible.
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
      <h3 id="public-rooms">
        Public rooms{rooms && rooms.length > 0 && <small>{rooms.length}</small>}
      </h3>
      {failed && !rooms ? (
        <Empty small state="failed" name="Public rooms unavailable" />
      ) : !rooms ? (
        <Empty small state="busy" name="Looking for rooms…" />
      ) : !rooms.length ? (
        <Empty small icon="signal" name="No public rooms right now" />
      ) : (
        <ul data-id="public-room-list">
          {rooms.map((room) => (
            <li key={room.room} data-room={room.name}>
              <b className="roomInitial" aria-hidden="true">
                {Array.from(room.dj || room.name)[0]?.toUpperCase()}
              </b>
              <span>
                <strong data-hint-clip>{room.name}</strong>
                <span>
                  {room.dj} · {room.listeners} listening
                </span>
                <small>
                  {room.requests ? "DJ requests open" : "Listen only"}
                </small>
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
