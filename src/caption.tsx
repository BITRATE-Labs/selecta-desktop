import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { complain, send, type Snapshot } from "./api";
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
    !!s.record,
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
        {title ? (
          <span className="roomCaption" data-drag data-hint={title}>
            {title}
          </span>
        ) : (
          <strong data-drag>
            Selecta
            {update && <small data-drag>{update.current.app}</small>}
          </strong>
        )}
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
