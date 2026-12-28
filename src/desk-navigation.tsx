import { Visuals } from "./visuals";
import { publicListenerRoom } from "./stream-layout";
import { type Snapshot } from "./api";
import { Icon } from "./icons";
import { browserMusic } from "./browser-music";
import { presetNames, presets, type Preset, useLayout } from "./layout";
import { on } from "./flags";
import { ariaKeys, keys } from "./shortcuts";

import type { ShowPanel } from "./app/panels";
import type { usePreferences } from "./app/view";

type DeskView = ReturnType<typeof useLayout>;
type Preferences = ReturnType<typeof usePreferences>;

export function DeskSearch({ show }: { show: ShowPanel }) {
  return (
    <button
      type="button"
      className="bare deskSearch"
      data-id="title-search"
      aria-label="Search tracks, playlists, actions and settings"
      aria-keyshortcuts={ariaKeys(keys.search)}
      aria-haspopup="dialog"
      data-hint={"Search · " + keys.search}
      onClick={() => show("quick-find")}
    >
      <Icon name="search" size={16} />
      <span>Search</span>
      <kbd aria-hidden="true">{keys.search}</kbd>
    </button>
  );
}

function LayoutControls({
  view: { layout, patch },
  prefs: { customize, preferences },
}: {
  view: DeskView;
  prefs: Preferences;
}) {
  const lockLabel = layout.locked ? "Unlock layout sizes" : "Lock layout sizes";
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
        aria-label={lockLabel}
        data-hint={lockLabel}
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
  const midiLabel = browserMusic.selectaMidi
    ? "Connect controller"
    : "MIDI Learn";
  const presetIcon = {
    keyboard: "keyboard",
    controller: "midi",
    review: "takes",
    practice: "loop",
  } as const;
  return (
    <nav aria-label="Desk tools">
      {on("stage") && (
        <Visuals
          monitorHost={monitorHost}
          listenerRoom={publicListenerRoom(s)}
        />
      )}
      <button
        className="bare"
        aria-label="Recordings"
        data-hint="Recordings"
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
        data-hint="Audio outputs"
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
        aria-label={midiLabel}
        data-hint={midiLabel}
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
      <label
        className="presetPicker"
        data-hint={"Display preset · " + presetNames[preset]}
      >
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
        <Icon name={presetIcon[preset]} size={17} />
        <Icon name="down" size={14} />
      </label>
      <LayoutControls view={view} prefs={prefs} />
    </nav>
  );
}
