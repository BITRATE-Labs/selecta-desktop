import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { complain } from "./api";
import { Logo } from "./widgets";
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

export function Caption({ children }: { children: ReactNode }) {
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
          <Logo />
        </button>
        <strong data-drag>Selecta</strong>
      </div>
      {children}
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
