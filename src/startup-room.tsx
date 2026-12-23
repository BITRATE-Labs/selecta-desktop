import { useEffect, useRef, useState } from "react";
import { send, type Library, type Snapshot } from "./api";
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

const key = "selecta-startup-room-v1";
function stored() {
  try {
    return readPreset(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return null;
  }
}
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

function Editor({
  initial,
  enabled = true,
  close,
}: {
  initial: Preset;
  enabled?: boolean;
  close?: () => void;
}) {
  const [p, set] = useState(initial);
  const [on, enable] = useState(enabled);
  const [persisted, setPersisted] = useState(enabled);
  const [status, report] = useState("");
  const valid = readPreset(p);
  function save() {
    if (on && !valid) return;
    try {
      if (on) localStorage.setItem(key, JSON.stringify(valid));
      else localStorage.removeItem(key);
      setPersisted(on);
      report(on ? "Startup room saved" : "Selecta will open solo");
    } catch {
      report("Could not save startup settings.");
    }
  }
  return (
    <div className="startupEditor" onChange={() => report("")}>
      {!close && (
        <label>
          Start a room when Selecta opens
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => enable(e.target.checked)}
          />
        </label>
      )}
      {on && (
        <>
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
          <label>
            Who can listen
            <select
              value={p.listed ? "public" : "code"}
              onChange={(e) =>
                set({ ...p, listed: e.target.value === "public" })
              }
            >
              <option value="code">Unlisted with a code</option>
              <option value="public">Public</option>
            </select>
          </label>
          <label>
            Requests to DJ
            <select
              value={!p.requests ? "off" : p.autoApprove ? "auto" : "ask"}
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
          <label>
            Allow reactions
            <input
              type="checkbox"
              checked={p.reactions}
              onChange={(e) => set({ ...p, reactions: e.target.checked })}
            />
          </label>
          <p>
            {p.listed
              ? "Anyone can listen when Selecta opens."
              : "Listeners need a code."}{" "}
            {!p.requests
              ? "DJ requests are off."
              : !p.autoApprove && "You approve DJs."}{" "}
            {p.openControl
              ? "DJs can control every deck."
              : "DJs can take empty decks."}
          </p>
          {p.autoApprove && <ShareWarning />}
        </>
      )}
      {(on || persisted || status) && (
        <div className="settingsActions">
          <button type="button" disabled={on && !valid} onClick={save}>
            {on ? "Save startup room" : "Save"}
          </button>
          {close && (
            <button type="button" onClick={close}>
              Close
            </button>
          )}
          <span role="status">{status}</span>
        </div>
      )}
    </div>
  );
}
export function StartupSettings() {
  const [saved] = useState(stored);
  return (
    <>
      <h3>On startup</h3>
      <Editor initial={saved ?? defaults()} enabled={!!saved} />
    </>
  );
}
export function SaveStartupRoom({
  listing,
  name,
}: {
  listing: Listing;
  name: string;
}) {
  const [edit, set] = useState(false);
  return edit ? (
    <Editor
      initial={{
        ...defaults(),
        ...listing,
        dj: name,
        name: listing.name || name,
      }}
      close={() => set(false)}
    />
  ) : (
    <button type="button" className="bare" onClick={() => set(true)}>
      Save as startup room
    </button>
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
      if (check) {
        const result = await send<string>("room", { startupCheck: true });
        if (!active() || result !== "ready") {
          if (active() && result === "previous") show("previous");
          return;
        }
      }
      if (!retry) {
        if ((await read()).room?.role !== "solo") return;
        created.current = "";
        show("starting");
        const invite = await send<string>("room", {
          startup: true,
          attempt: id,
          name: preset.dj,
          profile: null,
          invite: "",
          bringTracks: false,
          replaceDecks: s.view.board.decks.map(() => null),
        });
        if (!active()) return;
        created.current = invite;
      }
      const invite = created.current;
      show("configuring");
      for (let i = 0; i < 50; i++) {
        const { room } = await read();
        if (!room || room.invite !== invite) throw Error("Room changed");
        if (
          room.online &&
          room.group?.people.some(
            (p) => p.role === room.role && p.live && p.connected,
          )
        )
          break;
        await pause();
      }
      await configureRoom(preset, invite, read, async (change, publish) => {
        if (!active()) throw Error("Cancelled");
        if (publish) publishing = true;
        await send("manage", {
          startupInvite: invite,
          change,
          ...(publish ? { startupPolicy: preset } : {}),
        });
      });
      if (active()) show(undefined);
    } catch {
      if (!active()) return;
      const room = await send<Snapshot>("snapshot")
        .then((x) => x.room)
        .catch(() => undefined);
      if (!active()) return;
      if (room?.role === "solo") show("failed");
      else if (
        !publishing &&
        room &&
        room.invite === created.current &&
        room.group?.settings?.listed === "Listener code off" &&
        room.online
      )
        show("private");
      else show("check");
    } finally {
      if (attempt.current === id) attempt.current = 0;
    }
  }
  useEffect(() => {
    if (unsafe && (notice || attempt.current)) cancel();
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
      void send("room", { startupCheck: true }).catch(() => {});
    }
  });
  useEffect(() => {
    window.addEventListener("hashchange", cancel);
    return () => {
      window.removeEventListener("hashchange", cancel);
      cancel();
    };
  }, []);
  if (!notice || unsafe) return null;
  const solo = s.room?.role === "solo";
  return (
    <div className="startupNotice" role="status">
      {messages[notice]}
      {((solo && (notice === "previous" || notice === "failed")) ||
        notice === "private") && (
        <button onClick={() => void start(false, notice === "private")}>
          {notice === "previous" ? "Start another room" : "Retry"}
        </button>
      )}
      <button onClick={cancel}>{solo ? "Stay solo" : "Dismiss"}</button>
    </div>
  );
}
