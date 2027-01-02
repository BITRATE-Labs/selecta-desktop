import { accountProfile } from "./vrdex-data";
import { createPortal } from "react-dom";
import { Pop } from "./pop";
import { DeckAllocation } from "./room-deck-options";
import { RoomVisibility } from "./room-visibility";
import { myRoomTheme } from "./theme-session";
import { useEffect, useRef, useState } from "react";
import { complain, send, type Library, type Snapshot } from "./api";
import { savedName } from "./name-step";
import { setupHistory } from "./first-run";
import { djName, nameLimit } from "./shell-rules";
import type { Listing } from "./room-preferences";
import {
  configureRoom,
  idleDesk,
  readPreset,
  type Preset,
} from "./startup-policy";
import { openSharing, roomShareCount } from "./sharing";
import "./startup-room.css";

import { getSetting, setSetting, settingsSaved } from "./settings-store";
const stored = () => readPreset(getSetting("room.startup"));
/** A saved startup room opens at launch, and any dialog would cancel it. */
export const startsRoom = () => !!stored();
function defaults(): Preset {
  const dj = djName(savedName());
  return {
    version: 1,
    dj,
    name: dj,
    listed: false,
    requests: true,
    autoApprove: false,
    openControl: false,
    splitDecks: false,
    defaultDecks: 4,
    maxDecks: 4,
    allowCursors: getSetting("room.allowCursors"),
    reactions: true,
  };
}

function ShareWarning() {
  const [count, setCount] = useState<number>();
  useEffect(() => {
    void roomShareCount()
      .then(setCount)
      .catch(() => {});
  }, []);
  return (
    <p>
      Anyone who asks can DJ.{" "}
      {count != null && count > 0 && (
        <>
          {count} library {count === 1 ? "share applies" : "shares apply"} to
          all room DJs.{" "}
        </>
      )}
      <button type="button" className="bare" onClick={() => openSharing("all")}>
        Review library sharing
      </button>
    </p>
  );
}

function requestMode(p: Preset) {
  if (!p.requests) return "off";
  return p.autoApprove ? "auto" : "ask";
}

function Editor({
  initial,
  enabled = true,
  close,
  saved,
}: {
  initial: Preset;
  enabled?: boolean;
  close?: () => void;
  saved?: () => void;
}) {
  const [p, set] = useState(initial);
  const [on, enable] = useState(enabled);
  const [persisted, setPersisted] = useState(enabled);
  const [saving, wait] = useState(false);
  const [status, report] = useState("");
  const valid = readPreset(p);
  async function save() {
    if (saving || (on && !valid)) return;
    wait(true);
    try {
      setSetting("room.startup", on ? valid : null);
      await settingsSaved();
      if (saved) {
        saved();
        return;
      }
      setPersisted(on);
      report(on ? "Startup room saved" : "Selecta will open solo");
    } catch {
      report("Could not save startup settings.");
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset
      className="startupEditor startOptions"
      onChange={() => report("")}
      disabled={saving}
    >
      {!close && (
        <label className="check">
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => enable(e.target.checked)}
          />
          Start a room when Selecta opens
        </label>
      )}
      {on && (
        <>
          <div className="startupNames">
            <label>
              DJ name
              <input
                maxLength={nameLimit}
                value={p.dj}
                onChange={(e) => set({ ...p, dj: e.target.value })}
              />
            </label>
            <label>
              Room name
              <input
                maxLength={nameLimit}
                value={p.name}
                onChange={(e) => set({ ...p, name: e.target.value })}
              />
            </label>
          </div>
          <RoomVisibility
            prefix="startup"
            listed={p.listed}
            change={(listed) => set({ ...p, listed })}
          />
          <label>
            Requests to DJ
            <select
              value={requestMode(p)}
              onChange={(e) =>
                set({
                  ...p,
                  requests: e.target.value !== "off",
                  autoApprove: e.target.value === "auto",
                })
              }
            >
              <option value="off">Off</option>
              <option value="ask">Ask me</option>
              <option value="auto">Automatically approve</option>
            </select>
          </label>
          <label>
            Deck control
            <select
              value={p.openControl ? "all" : "assigned"}
              onChange={(e) =>
                set({ ...p, openControl: e.target.value === "all" })
              }
            >
              <option value="assigned">Assigned decks</option>
              <option value="all">All decks</option>
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              data-id="startup-splitDecks"
              checked={!!p.splitDecks}
              onChange={(e) =>
                set({
                  defaultDecks: 4,
                  maxDecks: 4,
                  ...p,
                  splitDecks: e.target.checked,
                })
              }
            />
            Assign decks to each DJ on join
          </label>
          {p.splitDecks && (
            <DeckAllocation
              prefix="startup"
              value={p}
              change={(next) => set({ ...p, ...next })}
            />
          )}
          {(
            [
              ["offerTheme", "Offer my theme to guests"],
              ["askLibrary", "Ask joining DJs to share their libraries"],
              ["allowCursors", "Allow room cursors"],
              ["reactions", "Allow reactions"],
            ] as const
          ).map(([key, label]) => (
            <label className="check" key={key}>
              <input
                type="checkbox"
                checked={p[key] ?? key === "allowCursors"}
                onChange={(e) => set({ ...p, [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
          {p.autoApprove && <ShareWarning />}
        </>
      )}
      {(on || persisted || status) && (
        <div className="settingsActions">
          {status && <span role="status">{status}</span>}
          {close && (
            <button type="button" className="bare" onClick={close}>
              Cancel
            </button>
          )}
          <button
            type="button"
            className="primary"
            data-id="save-startup-room"
            disabled={on && !valid}
            onClick={save}
          >
            {on ? "Save startup room" : "Save"}
          </button>
        </div>
      )}
    </fieldset>
  );
}
export function StartupSettings() {
  const [saved] = useState(stored);
  return <Editor initial={saved ?? defaults()} enabled={!!saved} />;
}
export function SaveStartupRoom({
  listing,
  name,
}: {
  listing: Listing;
  name: string;
}) {
  const [edit, set] = useState(false);
  const close = () => set(false);
  return (
    <>
      <button
        type="button"
        className="bare"
        data-id="edit-startup-room"
        onClick={() => set(true)}
      >
        Save as startup room
      </button>
      {edit &&
        createPortal(
          <Pop title="Startup room" close={close} scrollBody>
            <Editor
              initial={{
                ...defaults(),
                ...listing,
                dj: name,
                name: listing.name || name,
              }}
              close={close}
              saved={() => {
                close();
                complain("Startup room saved");
              }}
            />
          </Pop>,
          document.body,
        )}
    </>
  );
}

type Notice =
  "previous" | "starting" | "configuring" | "failed" | "private" | "check";
const messages: Record<Notice, string> = {
  previous: "A previous room may still be running. Use its invite to rejoin.",
  starting: "Starting room…",
  configuring: "Checking room settings…",
  failed: "Could not start the room.",
  private: "Room is private. Settings didn’t apply.",
  check: "Check room visibility in B2B.",
};
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 120));
const initialLink = !!location.hash;
const history = setupHistory();
async function waitForHost(read: () => Promise<Snapshot>, invite: string) {
  for (let i = 0; i < 50; i++) {
    const { room } = await read();
    if (!room || room.invite !== invite) throw Error("Room changed");
    if (
      room.online &&
      room.group?.people.some(
        (p) => p.role === room.role && p.live && p.connected,
      )
    )
      return;
    await pause();
  }
  throw Error("Room host unavailable");
}

function startupProblem(
  room: Snapshot["room"],
  invite: string,
  publishing: boolean,
): Notice {
  if (room?.role === "solo") return "failed";
  if (
    !publishing &&
    room?.online &&
    room.invite === invite &&
    room.group?.settings?.listed === "Listener code off"
  )
    return "private";
  return "check";
}

export function StartupRoom({
  s,
  lib,
  blocked,
  ready,
}: {
  s: Snapshot;
  lib: Library;
  blocked: boolean;
  ready: boolean;
}) {
  const [notice, show] = useState<Notice>();
  const tried = useRef(false);
  const attempt = useRef(0);
  const created = useRef("");
  const [preset] = useState(stored);
  const unsafe = blocked || !!location.hash || !idleDesk(s);
  function cancel() {
    const id = attempt.current;
    attempt.current = 0;
    if (id) void send("cancel_room", { attempt: id }).catch(() => {});
    show(undefined);
  }
  async function canStart(active: () => boolean) {
    const result = await send<string>("room", { startupCheck: true });
    if (!active()) return false;
    if (result === "previous") show("previous");
    return result === "ready";
  }
  async function createRoom(
    read: () => Promise<Snapshot>,
    id: number,
    dj: string,
    active: () => boolean,
  ) {
    if ((await read()).room?.role !== "solo") return false;
    created.current = "";
    show("starting");
    const invite = await send<string>("room", {
      startup: true,
      attempt: id,
      name: dj,
      profile: accountProfile(),
      invite: "",
      bringTracks: false,
      replaceDecks: s.view.board.decks.map(() => null),
    });
    if (!active()) return false;
    created.current = invite;
    return true;
  }
  async function start(check: boolean, retry = false) {
    if (!preset || unsafe || attempt.current) return;
    const id = Date.now();
    attempt.current = id;
    let publishing = false;
    const active = () => id === attempt.current && !location.hash;
    async function read() {
      const current = await send<Snapshot>("snapshot");
      if (!active() || !idleDesk(current)) throw Error("Session changed");
      return current;
    }
    try {
      if (check && !(await canStart(active))) return;
      if (!retry) {
        if (!(await createRoom(read, id, preset.dj, active))) return;
      }
      const invite = created.current;
      show("configuring");
      await waitForHost(read, invite);
      await configureRoom(
        preset,
        invite,
        read,
        async (change, publish) => {
          if (!active()) throw Error("Cancelled");
          if (publish) publishing = true;
          await send("manage", {
            startupInvite: invite,
            change,
            ...(publish ? { startupPolicy: preset } : {}),
          });
        },
        pause,
        preset.offerTheme ? myRoomTheme() : null,
      );
      if (active()) show(undefined);
    } catch {
      if (!active()) return;
      const room = await send<Snapshot>("snapshot")
        .then((x) => x.room)
        .catch(() => undefined);
      if (!active()) return;
      show(startupProblem(room, created.current, publishing));
    } finally {
      if (attempt.current === id) attempt.current = 0;
      // The decks from before a restart come back into the room.
      void send("room", { decksBack: true }).catch(() => {});
    }
  }
  useEffect(() => {
    if (unsafe && ((notice && notice !== "previous") || attempt.current))
      cancel();
    if (!ready || tried.current) return;
    tried.current = true;
    if (
      !unsafe &&
      !initialLink &&
      (history.seen || history.previousLayout) &&
      !lib.qa &&
      s.room?.role === "solo" &&
      preset
    )
      void start(true);
    else if (!lib.qa) {
      // Claim even a skipped launch so a webview reload cannot open a room.
      void send<string>("room", { startupCheck: true }).then(
        (result) => {
          if (result === "previous") show("previous");
          void send("room", { decksBack: true }).catch(() => {});
        },
        () => {},
      );
    }
  });
  useEffect(() => {
    window.addEventListener("hashchange", cancel);
    return () => {
      window.removeEventListener("hashchange", cancel);
      cancel();
    };
  }, []);
  if (!notice || (unsafe && notice !== "previous")) return null;
  const solo = s.room?.role === "solo";
  return (
    <div className="startupNotice" role="status">
      {messages[notice]}
      {!unsafe &&
        ((solo && (notice === "previous" || notice === "failed")) ||
          notice === "private") && (
          <button onClick={() => void start(false, notice === "private")}>
            {notice === "previous" ? "Start another room" : "Retry"}
          </button>
        )}
      <button onClick={cancel}>
        {solo && !unsafe ? "Stay solo" : "Dismiss"}
      </button>
    </div>
  );
}
