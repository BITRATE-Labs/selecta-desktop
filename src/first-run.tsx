import { deskInvite } from "./room-link";
import { FeatureSteps, hasFeatureSteps, skipSetupSteps } from "./feature-steps";
import { providers, providerNames } from "./music";
import { AnalyticsPreferences } from "./analytics-ui";
import { LoadOptions, PickupSettings } from "./pickup-settings";
import { useState, useEffect } from "react";
import {
  complain,
  issue,
  send,
  type Library,
  type Snapshot,
  type Midi,
} from "./api";
import { changeChoices } from "./control-choices";
import { settingsSaved } from "./settings-store";
import { callBP, type Activity } from "./beatport";
import { NameStep, saveName } from "./name-step";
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

const presets = [
  {
    id: "selecta",
    name: "Selecta preferred",
    text: "Smart Load picks a free or quiet deck. Matching tracks start in sync. Jog to adjust timing while keeping tempo.",
  },
  {
    id: "rekordbox",
    name: "Rekordbox-like",
    text: "Tracks load paused at the cue. You choose when to press Play and Sync. Turning the jog wheel switches Sync off.",
  },
] as const;

function Welcome({
  advance,
  s,
  finish,
  customize,
}: {
  s: Snapshot;
  advance: () => void;
  finish: () => void;
  customize: () => void;
}) {
  const [preset, choose] = useState<(typeof presets)[number]["id"]>("selecta");
  const [saving, save] = useState(false);
  async function apply(next: () => void) {
    const smart = preset === "selecta";
    save(true);
    try {
      // Reuse the individual controls so each remains editable in Settings.
      for (const [setting, on] of [
        ["smart_load", smart],
        ["jog_breaks_sync", !smart],
        ["sync", false],
      ] as const) {
        if (s.deck_settings[setting] !== on)
          await send("deck_setting", { setting, on });
      }
      changeChoices({ live: smart, assisted: false, firstAtZero: smart });
      await settingsSaved();
      next();
    } catch (e) {
      save(false);
      complain(e);
    }
  }
  return (
    <Pop
      title="Welcome to Selecta"
      close={finish}
      dismissal={saving ? "locked" : "explicit"}
    >
      <NameStep
        done={() => void apply(advance)}
        submitLabel={hasFeatureSteps(true) ? "Continue" : "Open decks"}
        saving={saving}
        customize={(name) => {
          saveName(name);
          void apply(customize);
        }}
      >
        <fieldset className="deckPresets" disabled={saving}>
          <legend>How do you want to load and sync tracks?</legend>
          {presets.map(({ id, name, text }) => (
            <label key={id}>
              <input
                type="radio"
                name="deck-preset"
                value={id}
                aria-label={name}
                aria-describedby={"preset-" + id}
                checked={preset === id}
                onChange={() => choose(id)}
              />
              <strong>{name}</strong>
              <span id={"preset-" + id}>{text}</span>
            </label>
          ))}
        </fieldset>
      </NameStep>
    </Pop>
  );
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
  const [features, openFeatures] = useState(false);
  const advance = () =>
    !deskInvite(location.hash) && hasFeatureSteps(true)
      ? openFeatures(true)
      : finish();
  function skip() {
    skipSetupSteps();
    finish();
  }
  if (features) return <FeatureSteps setup close={finish} />;
  if (!customizing)
    return (
      <Welcome
        s={s}
        finish={skip}
        advance={advance}
        customize={() => customize(true)}
      />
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
        {status && <small>{status}</small>}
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
      close={skip}
      dismissal="explicit"
    >
      <div className="firstRun">
        {step === 1 ? (
          <>
            <LoadOptions wizard />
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
                  Double-click picks a free or quiet deck. Only automatic starts
                  lower the fader.
                </small>
              </span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={s.deck_settings.jog_breaks_sync}
                onChange={(e) =>
                  void issue("deck_setting", {
                    setting: "jog_breaks_sync",
                    on: e.target.checked,
                  })
                }
              />
              <strong>Turn off Sync when I turn the jog wheel</strong>
            </label>
            <PickupSettings wizard />
            <AnalyticsPreferences expanded />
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
                : "",
              "Add music",
            )}
            {row(
              "xml",
              "Rekordbox",
              lib.native || lib.catalog?.linked
                ? "Linked"
                : lib.discovery?.database || lib.discovery?.files.length
                  ? "Library detected"
                  : "",
              "Open",
            )}
            {row(
              "linked-libraries",
              "Music libraries",
              collections.length ? collections.join(", ") + " linked" : "",
              "Open",
            )}
            {row(
              "beatport",
              "Beatport",
              signed ? "Signed in" : "",
              signed ? "Open" : "Connect",
            )}
          </>
        )}
        <div className="setupControls">
          <button className="bare" onClick={skip}>
            Skip setup
          </button>
          <span>{step} / 2</span>
          {step === 2 && <button onClick={() => next(1)}>Back</button>}
          <button
            className="primary"
            onClick={() => (step === 1 ? next(2) : advance())}
          >
            {step === 1 || hasFeatureSteps(true) ? "Continue" : "Open decks"}
          </button>
        </div>
      </div>
    </Pop>
  );
}
