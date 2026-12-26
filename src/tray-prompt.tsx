import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { complain } from "./api";
import { Pop } from "./widgets";
import "./tray-prompt.css";

/** Asked by the desk when the window closes with the tray setting on. The
 * desk decides when to ask, and names what is active. Rendered after the
 * app: it opens on top, and agents read the last modal in the page. */
export function TrayPrompt() {
  const [active, set] = useState<string[]>();
  const [silence, setSilence] = useState(false);
  useEffect(() => {
    const ask = (e: Event) => {
      setSilence(false);
      set((e as CustomEvent<string[]>).detail);
    };
    window.addEventListener("selecta-closing", ask);
    return () => window.removeEventListener("selecta-closing", ask);
  }, []);
  if (!active) return null;
  const cancel = () => set(undefined);
  const answer = (action: "quit" | { keepInTray: boolean }) => {
    cancel();
    void invoke("caption", { action }).catch(complain);
  };
  return (
    <Pop title="Keep Selecta in the tray?" close={cancel}>
      <div className="trayPrompt" data-id="tray-prompt">
        {active.length > 0 && (
          <p role="alert">Active now: {active.join(", ")}.</p>
        )}
        <p>These turn off until you open Selecta again:</p>
        <ul>
          <li>Sound and microphone</li>
          <li>Controllers</li>
          <li>Rooms</li>
          <li>OBS audio and visuals</li>
          <li>Agent control</li>
        </ul>
        <p>
          Any recording will stop and be saved. Loaded decks will be cleared.
        </p>
        {!active.length && (
          <label className="check">
            <input
              type="checkbox"
              data-id="tray-silence"
              checked={silence}
              onChange={(e) => setSilence(e.currentTarget.checked)}
            />
            Don’t show this again
          </label>
        )}
        <div className="trayActions">
          <button className="bare" data-id="tray-cancel" onClick={cancel}>
            Cancel
          </button>
          <button data-id="tray-quit" onClick={() => answer("quit")}>
            Quit Selecta
          </button>
          <button
            className="primary"
            data-id="tray-keep"
            onClick={() => answer({ keepInTray: silence })}
          >
            Keep in tray
          </button>
        </div>
      </div>
    </Pop>
  );
}
