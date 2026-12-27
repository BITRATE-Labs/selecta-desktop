import { Visuals } from "./visuals";
import { type Snapshot } from "./api";
import { Icon } from "./icons";
import { browserMusic } from "./browser-music";
import { presetNames, presets, type Preset, useLayout } from "./layout";
import { on } from "./flags";

import type { ShowPanel } from "./app/panels";
import type { usePreferences } from "./app/view";

type DeskView = ReturnType<typeof useLayout>;
type Preferences = ReturnType<typeof usePreferences>;

function LayoutControls({
  view: { layout, patch },
  prefs: { customize, preferences },
}: {
  view: DeskView;
  prefs: Preferences;
}) {
  return (
    <>
      <button
        className={"bare layoutButton " + (customize ? "chosen" : "")}
        data-panel
        data-hint="Customize layout"
        aria-label="Customize layout"
        data-id="viewPrefs"
        data-agent="viewPrefs"
        onClick={() => preferences(customize ? undefined : "Decks")}
      >
        <Icon name="settings" size={18} />
        <span>Layout</span>
      </button>
      <button
        className="bare layoutLock"
        data-panel
        data-id="layout-lock"
        data-agent="layout-lock"
        aria-pressed={layout.locked}
        aria-label={layout.locked ? "Unlock layout sizes" : "Lock layout sizes"}
        onClick={() => patch({ locked: !layout.locked })}
      >
        <Icon name={layout.locked ? "lock" : "unlock"} size={15} />
      </button>
    </>
  );
}

export function Navigation({
  s,
  view,
  prefs,
  monitorHost,
  busy,
  browseTakes,
  show,
  closePrefs,
}: {
  s: Snapshot;
  view: DeskView;
  prefs: Preferences;
  monitorHost: HTMLDivElement | null;
  busy: string;
  browseTakes: () => void;
  show: ShowPanel;
  closePrefs: () => void;
}) {
  const { preset, selectPreset } = view,
    { setSettings } = prefs,
    review = s.review;
  const presetIcon = {
    keyboard: "keyboard",
    controller: "midi",
    review: "takes",
    practice: "loop",
  } as const;
  return (
    <nav>
      {on("stage") && <Visuals monitorHost={monitorHost} />}
      <label className="presetPicker" data-hint={presetNames[preset]}>
        <Icon name={presetIcon[preset]} size={17} />
        <select
          aria-label="Display preset"
          data-id="display-preset"
          value={preset}
          disabled={!!review}
          onChange={(e) => selectPreset(e.target.value as Preset)}
        >
          {presets.map((p) => (
            <option key={p} value={p}>
              {presetNames[p]}
            </option>
          ))}
        </select>
      </label>
      <button
        className="bare"
        aria-label="Recordings"
        data-panel
        data-id="takes"
        data-agent="takes"
        disabled={!!busy}
        onClick={browseTakes}
      >
        <Icon name="takes" size={18} />
        <span>Recordings</span>
      </button>
      <button
        className="bare"
        data-panel
        data-id="audio"
        data-agent="audio"
        aria-label="Audio outputs"
        onClick={() => show("audio")}
      >
        <Icon name="speaker" size={18} />
        <span>
          Audio
          {s.obs && (
            <b className={"obsStatus" + (s.obs.connected ? " active" : "")}>
              OBS
            </b>
          )}
        </span>
      </button>
      <button
        className="bare"
        aria-label={
          browserMusic.selectaMidi ? "Connect controller" : "MIDI Learn"
        }
        data-panel
        data-id={browserMusic.selectaMidi ? "browser-midi" : "map-decks"}
        onClick={() => show(browserMusic.selectaMidi ? "midi" : "mapping")}
      >
        <Icon name="midi" size={19} />
        <span>MIDI</span>
      </button>
      {s.agent_enabled && (
        <button
          className="bare agentActive"
          onClick={() => {
            closePrefs();
            setSettings("privacy");
          }}
        >
          Agent on
        </button>
      )}
      <LayoutControls view={view} prefs={prefs} />
    </nav>
  );
}
