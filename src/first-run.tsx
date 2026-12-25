import { providers, providerNames } from "./music";
import { AnalyticsPreferences } from "./analytics-ui";
import { LiveLoadChoice, LoadOptions, PickupSettings } from "./pickup-settings";
import { useChoices } from "./control-choices";
import { useState, useEffect } from "react";
import { issue, send, type Library, type Snapshot, type Midi } from "./api";
import { callBP, type Activity } from "./beatport";
import { savedName, saveName } from "./name-step";
import { djName, nameLimit } from "./shell-rules";
import { Pop } from "./widgets";
import "./first-run.css";

export type SetupTool =
  "audio" | "midi" | "music" | "xml" | "linked-libraries" | "beatport";
export const desktopSetup = "__TAURI_INTERNALS__" in window;
const key = "selecta-setup-v1";
// Read before the layout effect writes the new profile's initial presets.
export function setupHistory() {
  try {
    return {
      seen: !!localStorage.getItem(key),
      previousLayout: !!localStorage.getItem("selecta-desktop.desk.2.preset"),
    };
  } catch {
    return { seen: true };
  }
}
export function finishSetup() {
  try {
    localStorage.setItem(key, "done");
  } catch {
    /* preferences unavailable */
  }
}
export function FirstRun({
  s,
  lib,
  step,
  next,
  open,
  finish,
}: {
  s: Snapshot;
  lib: Library;
  step: 1 | 2;
  next: (step: 1 | 2) => void;
  open: (tool: SetupTool) => void;
  finish: () => void;
}) {
  // Returning from a setup tool remounts this dialog on the equipment step.
  const [customizing, customize] = useState(
    () => step === 2 || setupHistory().seen,
  );
  const [name, rename] = useState(savedName);
  const { live } = useChoices();
  const [controller, device] = useState("Checking inputs…");
  const [signed, account] = useState<boolean>();
  useEffect(() => {
    if (step !== 2) return;
    let current = true;
    const read = () =>
      void send<Midi>("midi").then(
        (m) => {
          if (current)
            device(
              m.profile.stopped
                ? "Disconnected"
                : m.profile.device ||
                    (m.ports.length
                      ? "Choose an input"
                      : "No controller detected"),
            );
        },
        () => {
          if (current) device("Check MIDI settings");
        },
      );
    read();
    const timer = setInterval(read, 2500);
    void callBP<Activity>("status").then(
      (r) => {
        if (current) account(r.account.signed);
      },
      () => {},
    );
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [step]);
  if (!customizing)
    return (
      <Pop title="Welcome to Selecta" close={finish}>
        <div className="firstRun setupWelcome">
          <LiveLoadChoice smart={s.deck_settings.smart_load} />
          <p>Your sessions are recorded on this computer by default.</p>
          <div className="setupControls">
            <button className="bare" onClick={finish}>
              Skip setup
            </button>
            <button onClick={() => customize(true)}>Customize</button>
            <button className="primary" onClick={finish}>
              {live
                ? "Use recommended settings"
                : "Continue with Live load off"}
            </button>
          </div>
        </div>
      </Pop>
    );
  const row = (
    tool: SetupTool,
    label: string,
    status: string,
    action: string,
  ) => (
    <button type="button" className="setupRow" onClick={() => open(tool)}>
      <span>
        <strong>{label}</strong>
        <small>{status}</small>
      </span>
      <span>{action} ›</span>
    </button>
  );
  const audio = s.audio;
  const collections = providers
    .filter((k) => lib.collections?.[k])
    .map((k) => providerNames[k]);
  return (
    <Pop
      title={step === 1 ? "Customize Selecta" : "Check your setup"}
      close={finish}
      dismissOutside={false}
    >
      <div className="firstRun">
        {step === 1 ? (
          <>
            <LoadOptions wizard smart={s.deck_settings.smart_load} />
            <label className="check">
              <input
                type="checkbox"
                checked={s.deck_settings.smart_load}
                onChange={(e) =>
                  void issue("deck_setting", {
                    setting: "smart_load",
                    on: e.target.checked,
                  })
                }
              />
              <span>
                <strong>Smart Load</strong>
                <small>
                  Double-click to pick a deck automatically and lower its fader
                  to zero. Audible decks stay protected.
                </small>
              </span>
            </label>
            <PickupSettings wizard />
            <label>
              DJ name (optional)
              <input
                value={name}
                placeholder="Name shown in rooms"
                maxLength={nameLimit}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            {row(
              "audio",
              "Speakers",
              audio.running && !audio.continuing
                ? audio.choice.main || audio.detail || "Default output"
                : "Output unavailable",
              "Check audio",
            )}
            {row("midi", "Controller", controller, "Configure")}
            {row(
              "music",
              "Music folders",
              lib.songs.length
                ? lib.songs.length.toLocaleString() + " tracks in your library"
                : "Add tracks from this computer",
              "Add music",
            )}
            {row(
              "xml",
              "Rekordbox",
              lib.native || lib.catalog?.linked
                ? "Linked"
                : lib.discovery?.database || lib.discovery?.files.length
                  ? "Library detected"
                  : "Choose a library or XML file",
              "Open",
            )}
            {row(
              "linked-libraries",
              "Music libraries",
              collections.length
                ? collections.join(", ") + " linked"
                : "Import crates or playlists",
              "Open",
            )}
            {row(
              "beatport",
              "Beatport",
              signed ? "Signed in" : "Connect your Beatport account",
              signed ? "Open" : "Connect",
            )}
            <AnalyticsPreferences expanded />
          </>
        )}
        <div className="setupControls">
          <button className="bare" onClick={finish}>
            Skip setup
          </button>
          <span>{step} / 2</span>
          {step === 2 && <button onClick={() => next(1)}>Back</button>}
          <button
            className="primary"
            onClick={() => {
              if (step === 1) {
                saveName(djName(name));
                next(2);
              } else finish();
            }}
          >
            {step === 1 ? "Continue" : "Open decks"}
          </button>
        </div>
      </div>
    </Pop>
  );
}
