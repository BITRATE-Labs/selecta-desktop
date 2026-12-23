import { desktopSetup } from "./first-run";
import { StartupSettings } from "./startup-room";
import { analyticsConfigured } from "./analytics-ui";
import { mayEditMixer } from "./room-control";
import { DuplicateSetting } from "./playlist-duplicates";
import { useState } from "react";
import { clock, db, hasInputs, issue, send, slide, type Snapshot } from "./api";
import { LoadOptions, PickupSettings } from "./pickup-settings";
import { DeckDefaults, StemSettings } from "./deck-settings";
import {
  ViewButtons,
  Visibility,
  panes,
  type Pane,
  type useLayout,
} from "./layout";
import { Pop } from "./widgets";
import { browserMusic } from "./browser-music";
import { Icon } from "./icons";
import { AutoGainMeter, riderStatus } from "./output";
import { on } from "./flags";
import { ObsSetup } from "./panels";
import { AgentControl } from "./agent-control";
import { minutesLeft, type useRecordingFormat } from "./recordings";
import "./settings.css";
import { LabSettings } from "./lab-settings";

const sections = [
  ["appearance", "Appearance", "settings"],
  ["decks", "Decks", "mix"],
  ["audio", "Audio", "speaker"],
  ["controllers", "Controllers", "midi"],
  ["library", "Library & storage", "library"],
  ["recording", "Recording", "rec"],
  ["obs", "OBS & visuals", "signal"],
  ["privacy", "Connections & privacy", "shield"],
  ["labs", "Labs", "flask"],
] as const;
export type SettingsSection = (typeof sections)[number][0];
type Props = Omit<
  ReturnType<typeof useLayout>,
  "style" | "preset" | "selectPreset"
> & {
  s: Snapshot;
  section: SettingsSection;
  select: (section: SettingsSection) => void;
  close: () => void;
  preview: (pane: Pane) => void;
  show: (
    panel:
      | "linked-libraries"
      | "music"
      | "audio"
      | "master"
      | "midi"
      | "mapping"
      | "jumps"
      | "usage"
      | "vrdex"
      | "text"
      | "headset",
  ) => void;
  preload: boolean;
  onPreload: (value: boolean) => void;
  recording: ReturnType<typeof useRecordingFormat>;
  notice: string;
};

function RecordingOptions({ s, recording: r }: Pick<Props, "s" | "recording">) {
  const [error, warn] = useState("");
  const [busy, setBusy] = useState(false);
  const info = s.recordings;
  const minutes = minutesLeft(
    info?.free,
    s.record?.[1] ?? r.format !== "audio",
    s.record?.[2] ?? r.format !== "replay",
  );
  async function folder(action: "choose" | "default") {
    setBusy(true);
    warn("");
    try {
      await send("recordings", { action });
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {"__TAURI_INTERNALS__" in window && (
        <>
          <label>
            Save sessions automatically
            <input
              type="checkbox"
              checked={r.automatic}
              onChange={(e) => r.setAutomatic(e.currentTarget.checked)}
            />
          </label>
          <p>
            Starts on first playback and keeps pauses in the same session.
            Turning this off saves the current automatic take.
          </p>
        </>
      )}
      {"__TAURI_INTERNALS__" in window && (
        <>
          <label>
            Performance mode
            <input
              type="checkbox"
              checked={r.performance}
              onChange={(e) => r.setPerformance(e.target.checked)}
            />
          </label>
          <p>
            {r.performance
              ? "Performance counts the whole session as a live set. Make clips afterwards."
              : "Practice stays out of live history. Mark Mix still counts."}{" "}
            {(
              s.record
                ? !s.record[1]
                : hasInputs(s.audio) || r.format === "audio"
            )
              ? "WAV alone can’t identify tracks or doubles."
              : "Adjust the range later in Review → Edit set."}
          </p>
        </>
      )}
      <fieldset disabled={!!s.record || busy}>
        <label>
          Save as
          <select
            value={r.format}
            onChange={(e) => {
              const value = e.currentTarget.value;
              if (value === "audio" || value === "both" || value === "replay")
                r.change(value);
            }}
          >
            <option value="audio">Stereo mix · WAV</option>
            <option value="replay">Replay</option>
            <option value="both">WAV and Replay</option>
          </select>
        </label>
        <p>
          {hasInputs(s.audio)
            ? "Only WAV captures your line or microphone input. "
            : ""}
          Replay needs the original tracks. WAV excludes headphone cue.
        </p>
        {info && (
          <>
            <h3>Save new recordings to</h3>
            <p className="folderPath">{info.folder}</p>
            <p>
              {info.free == null
                ? "Free space unknown"
                : (info.free / 2 ** 30).toFixed(1) + " GiB free"}
              {minutes != null && " · about " + minutes + " min left"}
            </p>
            <button onClick={() => void folder("choose")}>
              Choose folder…
            </button>
            {info.custom && (
              <button onClick={() => void folder("default")}>
                Use default
              </button>
            )}
          </>
        )}
      </fieldset>
      {s.record && !info?.automatic && (
        <p>Stop recording to change these settings.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function Settings({
  s,
  section,
  select,
  close,
  show,
  preview,
  layout,
  patch,
  view,
  selectView,
  preload,
  onPreload,
  recording,
  notice,
}: Props) {
  const { board, levels } = s.view;
  const playing = board.decks
    .flatMap((d, i) => (d.playing ? [i + 1] : []))
    .join(", ");
  const output = board.output;
  const readOnly = !!s.review || !mayEditMixer(s);
  return (
    <Pop
      title="Settings"
      close={close}
      heading={
        <>
          <button className="bare" data-id="settings-back" onClick={close}>
            ‹ Back to mix
          </button>
          <div className="settingsStatus">
            <span>{playing ? "Playing · " + playing : "Decks stopped"}</span>
            <span>Master {db(levels.master)}</span>
            {s.agent_enabled && <span>Agent access on</span>}
            {s.record && <strong>● REC {clock(s.record[0])}</strong>}
          </div>
        </>
      }
    >
      <div className="settingsPage">
        <nav aria-label="Settings sections">
          <h2>Settings</h2>
          {sections.map(([key, label, icon]) => (
            <button
              key={key}
              data-id={"settings-" + key}
              className="bare"
              aria-current={section === key ? "page" : undefined}
              onClick={() => select(key)}
            >
              <Icon name={icon} size={18} />
              {label}
            </button>
          ))}
        </nav>
        <section
          key={section}
          className="settingsBody"
          aria-labelledby="sectionTitle"
        >
          <h2 id="sectionTitle">
            {sections.find(([key]) => section === key)?.[1]}
          </h2>
          {section === "labs" && <LabSettings />}
          {section === "appearance" && (
            <>
              <ViewButtons view={view} selectView={selectView} />
              {"__TAURI_INTERNALS__" in window && (
                <label>
                  Ask before closing Selecta
                  <input
                    type="checkbox"
                    checked={s.deck_settings.confirm_close}
                    onChange={(e) =>
                      void issue("deck_setting", {
                        setting: "confirm_close",
                        on: e.currentTarget.checked,
                      })
                    }
                  />
                </label>
              )}
              <div className="settingsActions">
                <button onClick={() => preview("Decks")}>
                  Customize on decks
                </button>
                <button onClick={() => show("text")}>Text size…</button>
                {on("steamvr") && (
                  <button onClick={() => show("headset")}>
                    Headset display…
                  </button>
                )}
              </div>
              <h3>Show in this view</h3>
              <Visibility layout={layout} patch={patch} />
              <details>
                <summary>Advanced · more layout controls</summary>
                {panes.map((tab) => (
                  <div key={tab}>
                    <h3>{tab}</h3>
                    <Visibility
                      advanced
                      layout={layout}
                      patch={patch}
                      tab={tab}
                    />
                    <button onClick={() => preview(tab)}>
                      Adjust {tab.toLowerCase()} on screen
                    </button>
                  </div>
                ))}
              </details>
            </>
          )}
          {section === "decks" && (
            <>
              <h3>When loading a track</h3>
              <LoadOptions />
              <DeckDefaults settings={s.deck_settings} />
              <button onClick={() => show("jumps")}>Beat jump pads…</button>
            </>
          )}
          {section === "audio" && (
            <>
              <h3>Master and headphones</h3>
              <p>{s.audio.detail}</p>
              <p>
                {s.audio.choice.main || "System default"} ·{" "}
                {s.audio.separate
                  ? "Separate cue"
                  : s.audio.choice.speaker_cue
                    ? "Speaker cue"
                    : "Shared output"}
              </p>
              <button onClick={() => show("audio")}>Configure outputs…</button>
              {output && !output.legacy && (
                <>
                  <h3>Master processing</h3>
                  <p>
                    Headroom {output.headroom} dB · Auto gain{" "}
                    {output.rider ? "on" : "off"} · Upward compression{" "}
                    {output.upward ? "on" : "off"} · Limiter{" "}
                    {output.limiter ? "on" : "off"}
                  </p>
                  <details>
                    <summary>Advanced · sound processing</summary>
                    <label className="riderLimit">
                      Max boost
                      <input
                        type="range"
                        data-id="bus-rider-max"
                        min={0}
                        max={12}
                        step={0.5}
                        disabled={readOnly}
                        value={output.rider_max}
                        aria-label="Max boost"
                        aria-valuetext={
                          output.rider_max === 0
                            ? "Cut only"
                            : "+" + output.rider_max + " dB"
                        }
                        onChange={(e) =>
                          slide(
                            0,
                            board.decks[0],
                            "rider_max",
                            e.currentTarget.valueAsNumber,
                          )
                        }
                        onDoubleClick={() =>
                          slide(0, board.decks[0], "rider_max", 6)
                        }
                      />
                      <output>
                        {output.rider_max === 0
                          ? "Cut only"
                          : "+" + output.rider_max + " dB"}
                      </output>
                    </label>
                    {output.rider && output.limiter && (
                      <>
                        <AutoGainMeter
                          reduction={levels.rider ?? 0}
                          cap={output.rider_max}
                        />
                        <p>{riderStatus(levels, output.rider_max)}</p>
                      </>
                    )}
                    <p>
                      {output.upward && output.rider && output.limiter
                        ? "Auto gain boosts first. Upward compression can add the rest."
                        : "Default +6 dB. Set to 0 for cuts only."}
                    </p>
                    <button onClick={() => show("master")}>
                      Master EQ and dynamics
                    </button>
                  </details>
                </>
              )}
            </>
          )}
          {section === "controllers" && (
            <>
              <h3>MIDI devices</h3>
              {!s.review && <PickupSettings />}
              <p>
                {s.review
                  ? "Return to the decks to edit controller settings."
                  : "Check ports, reconnect a controller or adjust deck lights."}
              </p>
              <button disabled={!!s.review} onClick={() => show("midi")}>
                Controller settings…
              </button>
              {!browserMusic.selectaMidi && (
                <details>
                  <summary>Advanced · mapping</summary>
                  <button disabled={!!s.review} onClick={() => show("mapping")}>
                    MIDI Learn…
                  </button>
                </details>
              )}
            </>
          )}
          {section === "library" && (
            <>
              <button
                disabled={!!s.review}
                onClick={() => show("linked-libraries")}
              >
                Music libraries…
              </button>
              <button disabled={!!s.review} onClick={() => show("music")}>
                Music folders…
              </button>
              <label>
                Key notation
                <select
                  value={layout.camelot ? "wheel" : "musical"}
                  onChange={(e) =>
                    patch({ camelot: e.currentTarget.value === "wheel" })
                  }
                >
                  <option value="wheel">Camelot · 7A</option>
                  <option value="musical">Musical · Dm</option>
                </select>
              </label>
              <label>
                Preload local tracks
                <input
                  type="checkbox"
                  data-id="local-preload"
                  checked={layout.readAhead}
                  onChange={(e) => patch({ readAhead: e.target.checked })}
                />
              </label>
              <p>
                Prepare selected and nearby tracks in solo mode for this view.
              </p>
              <DuplicateSetting />
              {on("stems") && <StemSettings settings={s.deck_settings} />}
            </>
          )}
          {section === "recording" && (
            <RecordingOptions s={s} recording={recording} />
          )}
          {section === "obs" && (
            <>
              <ObsSetup s={s} />
            </>
          )}
          {section === "privacy" && (
            <>
              {desktopSetup && <StartupSettings />}
              <label>
                Share previews in B2B
                <input
                  data-id="auto-preview"
                  type="checkbox"
                  checked={preload}
                  onChange={(e) => onPreload(e.target.checked)}
                />
              </label>
              <p>
                Hovering a track in a room shares a short preview. Private
                tracks stay locked.
              </p>
              <div className="settingsActions">
                <button onClick={() => show("vrdex")}>VRDex profile…</button>
                {(desktopSetup || analyticsConfigured) && (
                  <button onClick={() => show("usage")}>
                    Usage analytics…
                  </button>
                )}
              </div>
              {on("agent") && (
                <>
                  <AgentControl />
                  <label>
                    Show agent moves in this view
                    <input
                      type="checkbox"
                      checked={layout.agentMoves}
                      onChange={(e) => patch({ agentMoves: e.target.checked })}
                    />
                  </label>
                </>
              )}
            </>
          )}
        </section>
      </div>
      {(s.recordings?.stopped || notice) && (
        <div className="settingsNotice" role="status">
          {s.recordings?.stopped || notice}
        </div>
      )}
    </Pop>
  );
}
