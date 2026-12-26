import { Friends } from "./friends";
import { version as appVersion } from "../package.json";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Avatar } from "./room-people";
import { getVrdexProfile, showVrdexPictures } from "./vrdex-data";
import { savedName, saveName } from "./name-step";
import { djName, nameLimit } from "./shell-rules";
import { complain, send, type Room, type Snapshot } from "./api";
import { Logo, Pop } from "./widgets";
import { restartWarning, updateButton } from "./shell-rules";
import type { UpdateState } from "./updates";
import { PlayRequests } from "./audience";
import "./caption.css";

type WindowAction =
  "drag" | "minimize" | "toggle" | "menu" | "contextMenu" | "close";
function request(action: WindowAction) {
  void invoke("caption", { action }).catch(complain);
}

function isBar(e: MouseEvent) {
  const t = e.target;
  return (
    t instanceof Element &&
    (t === e.currentTarget || !!t.closest("[data-drag]"))
  );
}

// Renders nothing until a newer version is known. Never forces a restart.
function UpdateButton({
  s,
  state,
  open,
}: {
  s: Snapshot;
  state?: UpdateState;
  open: () => void;
}) {
  const [restarting, setRestarting] = useState(false);
  const [asking, ask] = useState("");
  const button = updateButton(state, restarting);
  if (!button) return null;
  const room = s.room?.role !== "solo" && !s.review ? s.room : undefined;
  const g = room?.group;
  const warning = restartWarning(
    s.view.board.decks.some((d) => d.playing),
    !!s.record && !s.recordings?.automatic,
    !room
      ? "solo"
      : g?.timing.leader === room.role && g.people.length > 1
        ? "keeper"
        : "member",
  );
  async function restart() {
    ask("");
    setRestarting(true);
    try {
      await send("updates", { action: "restart" });
      // The usual close path: the room clock guard and recording flush.
      await invoke("caption", { action: "close" });
    } catch (e) {
      complain(e);
    }
    // Still here: the close guard kept the window open, or the restart failed.
    window.setTimeout(() => setRestarting(false), 4000);
  }
  return (
    <>
      <button
        type="button"
        className={"updateButton" + (button.restart ? " bare" : "")}
        data-id="title-update"
        disabled={restarting}
        onClick={() =>
          !button.restart ? open() : warning ? ask(warning) : void restart()
        }
      >
        {button.label}
        {button.restart && <span>{button.version}</span>}
      </button>
      {asking && (
        <Pop title="Restart to update?" close={() => ask("")}>
          <div className="updatePanel">
            <p>{asking}</p>
            <div className="updateActions">
              <button className="bare" onClick={() => ask("")}>
                Not now
              </button>
              <button
                className="primary"
                data-id="title-update-confirm"
                onClick={() => void restart()}
              >
                Restart
              </button>
            </div>
          </div>
        </Pop>
      )}
    </>
  );
}

export function Caption({
  children,
  s,
  update,
  openUpdates,
}: {
  children: ReactNode;
  s: Snapshot;
  update?: UpdateState;
  openUpdates: () => void;
}) {
  const group = s.room?.group;
  const title =
    group && !group.ended
      ? group.settings?.listing ||
        group.people.find((p) => p.access === "owner")?.name ||
        "B2B room"
      : "";
  useEffect(() => {
    const old = document.title;
    if (title) document.title = title + " | Selecta";
    if ("__TAURI_INTERNALS__" in window && title)
      void invoke("caption", { action: { roomTitle: title } }).catch(complain);
    return () => {
      document.title = old;
      if ("__TAURI_INTERNALS__" in window && title)
        void invoke("caption", { action: { roomTitle: "" } }).catch(complain);
    };
  }, [title]);
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let query = 0;
    const refresh = () => {
      const mark = ++query;
      void invoke<boolean>("caption", { action: "maximized" }).then((value) => {
        if (mark === query) setMaximized(value);
      }, complain);
    };
    const altSpace = (e: KeyboardEvent) => {
      // The desktop title bar has its own menu. Keep left Alt from
      // activating the host menu, leaving AltGr and chord events alone.
      if (
        e.code === "AltLeft" &&
        e.key === "Alt" &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.isComposing &&
        "__TAURI_INTERNALS__" in window
      ) {
        e.preventDefault();
        return;
      }
      if (e.altKey && e.code === "Space" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) request("menu");
      }
    };
    refresh();
    window.addEventListener("resize", refresh);
    window.addEventListener("keydown", altSpace, true);
    return () => {
      ++query;
      window.removeEventListener("resize", refresh);
      window.removeEventListener("keydown", altSpace, true);
    };
  }, []);
  return (
    <header
      onMouseDown={(e) => {
        if (e.button !== 0 || !isBar(e)) return;
        e.preventDefault();
        request(e.detail === 2 ? "toggle" : "drag");
      }}
      onContextMenu={(e) => {
        if (!isBar(e)) return;
        e.preventDefault();
        request("contextMenu");
      }}
    >
      <div className="brand">
        <button
          type="button"
          aria-label="Window menu"
          data-id="window-menu"
          onClick={() => request("menu")}
          onContextMenu={(e) => {
            e.preventDefault();
            request("contextMenu");
          }}
        >
          <Logo levels={s.view.levels} />
        </button>
        <strong data-drag>
          Selecta
          <small data-drag>{appVersion}</small>
        </strong>
      </div>
      {children}
      <PlayRequests />
      <UpdateButton s={s} state={update} open={openUpdates} />
      <div role="group" className="windowTools" aria-label="Window controls">
        <button
          type="button"
          aria-label="Minimize"
          data-id="window-minimize"
          onClick={() => request("minimize")}
        >
          <svg viewBox="0 0 12 12" aria-hidden>
            <path d="M1 6.5h10" />
          </svg>
        </button>
        <button
          type="button"
          aria-label={maximized ? "Restore down" : "Maximize"}
          data-id="window-maximize"
          onClick={() => request("toggle")}
        >
          <svg viewBox="0 0 12 12" aria-hidden>
            <path
              d={
                maximized
                  ? "M1.5 3.5h7v7h-7zM3.5 3.5v-2h7v7h-2"
                  : "M1.5 1.5h9v9h-9z"
              }
            />
          </svg>
        </button>
        <button
          type="button"
          aria-label="Close"
          data-id="window-close"
          onClick={() => request("close")}
        >
          <svg viewBox="0 0 12 12" aria-hidden>
            <path d="M1.5 1.5l9 9m-9 0 9-9" />
          </svg>
        </button>
      </div>
    </header>
  );
}

function identity() {
  return {
    name: savedName(),
    profile: getVrdexProfile() ?? undefined,
    pictures: showVrdexPictures(),
  };
}
export function ProfileControl({
  room,
  openProfile,
  openSettings,
}: {
  room?: Room;
  openProfile: () => void;
  openSettings: () => void;
}) {
  const [local, refresh] = useState(identity);
  const [draft, edit] = useState(local.name);
  useEffect(() => {
    const update = () => refresh(identity());
    window.addEventListener("selecta-profile", update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener("selecta-profile", update);
      window.removeEventListener("storage", update);
    };
  }, []);
  const group = room?.group;
  const me = group?.people.find((p) => p.role === room?.role);
  const name = me?.name || local.name || "DJ";
  const title =
    group && !group.ended
      ? group.settings?.listing ||
        group.people.find((p) => p.access === "owner")?.name ||
        "B2B room"
      : "";
  const close = () => document.getElementById("dj-profile")?.hidePopover();
  return (
    <div className="grow captionSpace">
      <span className="profileDrag" data-drag />
      <button
        className="bare profileButton"
        aria-label={"DJ profile, " + name}
        data-hint="DJ profile and settings"
        popoverTarget="dj-profile"
        onClick={(e) => {
          edit(local.name || me?.name || "");
          const r = e.currentTarget.getBoundingClientRect();
          const p = document.getElementById("dj-profile")!;
          p.style.left =
            Math.max(
              6,
              Math.min(window.innerWidth - 272, r.left + r.width / 2 - 132),
            ) + "px";
          p.style.top = r.bottom + 6 + "px";
        }}
      >
        <Avatar
          key={String(local.pictures)}
          person={{ role: room?.role ?? "solo", name, profile: local.profile }}
        />
        <span className="profileName" data-hint-clip>
          {name}
        </span>
      </button>
      {title && title !== name && (
        <span className="roomCaption" data-drag data-hint-clip>
          {title}
        </span>
      )}
      <span className="profileDrag" data-drag />
      <div id="dj-profile" popover="auto" className="profileMenu">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const next = djName(draft);
            if (next) {
              saveName(next);
              close();
            }
          }}
        >
          <label>
            {me ? "DJ name for your next room" : "DJ name"}
            <input
              maxLength={nameLimit}
              value={draft}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={!djName(draft) || djName(draft) === local.name}
          >
            Save
          </button>
        </form>
        {title && <div className="profileRoom">Room · {title}</div>}
        {import.meta.env.VITE_SELECTA_FRIENDS === "true" && (
          <Friends room={room} name={local.name} closeMenu={close} />
        )}
        {"__TAURI_INTERNALS__" in window && (
          <button
            className="bare"
            onClick={() => {
              close();
              openProfile();
            }}
          >
            VRDex profile…
          </button>
        )}
        <button
          className="bare"
          onClick={() => {
            close();
            openSettings();
          }}
        >
          Settings…
        </button>
      </div>
    </div>
  );
}
