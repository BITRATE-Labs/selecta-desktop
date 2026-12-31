import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { complain } from "./api";
import { Icon } from "./icons";
import { ariaKeys, keys, withKey } from "./shortcuts";

type WindowAction =
  | "drag"
  | "minimize"
  | "toggle"
  | "menu"
  | "contextMenu"
  | "close"
  | "attention";
export function request(action: WindowAction) {
  void invoke("caption", { action }).catch(complain);
}

/** The top right corner of the window, in every view that fills it. On a page
 * over the mix the X leaves the page. It never ends Selecta from there. */
export function WindowTools({
  openSettings,
  leave,
}: {
  openSettings?: () => void;
  leave?: () => void;
}) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let query = 0;
    const refresh = () => {
      const mark = ++query;
      void invoke<boolean>("caption", { action: "maximized" }).then((value) => {
        if (mark === query) setMaximized(value);
      }, complain);
    };
    refresh();
    window.addEventListener("resize", refresh);
    return () => {
      ++query;
      window.removeEventListener("resize", refresh);
    };
  }, []);
  return (
    <div role="group" className="windowTools" aria-label="Window controls">
      {openSettings && (
        <button
          type="button"
          aria-label="Settings"
          aria-keyshortcuts={ariaKeys(keys.settings)}
          data-hint={withKey("Settings", keys.settings)}
          data-id="title-settings"
          onClick={openSettings}
        >
          <Icon name="cog" />
        </button>
      )}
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
        aria-label={leave ? "Back to mix" : "Close"}
        data-hint={leave && "Back to mix"}
        data-id="window-close"
        onClick={leave ?? (() => request("close"))}
      >
        <svg viewBox="0 0 12 12" aria-hidden>
          <path d="M1.5 1.5l9 9m-9 0 9-9" />
        </svg>
      </button>
    </div>
  );
}
