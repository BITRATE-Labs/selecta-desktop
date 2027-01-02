import { desktopSetup } from "./first-run";
import { AppearanceSettings } from "./theme";
import { setSetting, useSetting } from "./settings-store";
import { PadTabsEditor, usePadTabs } from "./pad-tabs";
import { padNames } from "./pad-banks";
import { JoinDecks } from "./room-deck-options";
import { StartupSettings } from "./startup-room";
import { AnalyticsPreferences, analyticsConfigured } from "./analytics-ui";
import { DuplicateSetting } from "./playlist-duplicates";
import { AnalysisBpm } from "./analysis-bpm";
import { useEffect, useState } from "react";
import { complain, issue, onSettingsChanged, send } from "./api";
import { LoadOptions, PickupSettings } from "./pickup-settings";
import {
  DeckAdvanced,
  DeckDefaults,
  StemCache,
  StemSettings,
} from "./deck-settings";
import { browserMusic } from "./browser-music";
import { DiscordActivity } from "./discord-activity";
import { AgentControl } from "./agent-control";
import { AssistantOptions } from "./assistant/options";
import { minutesLeft } from "./recording-space";
import { modes, updateStatus } from "./updates";
import { EnrichmentSettings } from "./enrichment";
import { LabSettings } from "./lab-settings";
import { MyComputers } from "./my-computers";
import type { SettingsProps as Props } from "./settings";
import {
  Row,
  ResetAll,
  Line,
  Switch,
  desktop,
  label,
  has,
} from "./settings-rows";

function Updates({ show }: Pick<Props, "show">) {
  const [policy, set] = useState<string>();
  useEffect(() => {
    const read = () =>
      void updateStatus().then(
        (u) => set(modes[u.policy]),
        () => set(undefined),
      );
    read();
    // An agent may change the policy.
    return onSettingsChanged(read);
  }, []);
  return <Line k="updates" status={policy} onClick={() => show("updates")} />;
}
/** On the finished picture of the visuals, for every screen that shows them. */
function LimitFlashing() {
  const [on, set] = useState(false);
  const ask = (on?: boolean) =>
    void send<boolean>("visuals", { action: "limit", on }).then(set, complain);
  useEffect(() => ask(), []);
  return <Switch k="visuals.limitFlashing" checked={on} change={ask} />;
}

function RecordingOptions({ s, recording: r }: Pick<Props, "s" | "recording">) {
  const minimum = useSetting("record.minimumBars");
  const repeats = useSetting("record.repeats");
  const review = useSetting("record.review");
  const [error, warn] = useState("");
  const [busy, setBusy] = useState(false);
  const info = s.recordings;
  const minutes = minutesLeft(
    info?.free,
    r.format !== "audio",
    r.format !== "replay",
    r.automatic,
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
      {desktop && (
        <>
          <Switch
            k="record.auto"
            checked={r.automatic}
            change={r.setAutomatic}
          />
        </>
      )}
      <Switch
        k="record.review"
        checked={review}
        change={(v) => setSetting("record.review", v)}
      />
      <fieldset disabled={busy}>
        <Row id="record.format">
          <label>
            {label("record.format")}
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
          {r.format === "replay" && <p>Replay needs the original tracks.</p>}
        </Row>
        <Row id="record.minimumBars">
          <label>
            {label("record.minimumBars")}
            <select
              value={minimum}
              onChange={(e) =>
                setSetting("record.minimumBars", Number(e.target.value))
              }
            >
              {Array.from({ length: 17 }, (_, i) => (
                <option key={i} value={i}>
                  {i === 0 ? "Any time" : i === 1 ? "1 bar" : i + " bars"}
                </option>
              ))}
            </select>
          </label>
          <p>
            Sets count tracks heard on Master. Session history keeps every load.
          </p>
        </Row>
        <Switch
          k="record.repeats"
          checked={repeats}
          change={(v) => setSetting("record.repeats", v)}
        />
        {info && (
          <Row id="record.folder">
            <div className="settingLine">
              <span>
                {label("record.folder")}
                <small className="folderPath">{info.folder}</small>
                <small>
                  {info.free == null
                    ? "Free space unknown"
                    : (info.free / 2 ** 30).toFixed(1) + " GiB free"}
                  {minutes != null && " · about " + minutes + " min left"}
                </small>
              </span>
              <span className="settingsActions">
                {info.custom && (
                  <button onClick={() => void folder("default")}>
                    Use default
                  </button>
                )}
                <button onClick={() => void folder("choose")}>Choose…</button>
              </span>
            </div>
          </Row>
        )}
      </fieldset>
      {s.record && <p>From the next recording</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function GeneralOptions({
  s,
  layout,
  patch,
  preview,
  show,
}: Pick<Props, "s" | "layout" | "patch" | "preview" | "show">) {
  return (
    <>
      <Line k="keyboard" onClick={() => show("shortcuts")} />
      <AppearanceSettings />
      <Row id="record.startMode">
        <label>
          {label("record.startMode")}
          <select
            data-id="startup-mode"
            value={useSetting("record.startMode")}
            onChange={(e) => setSetting("record.startMode", e.target.value)}
          >
            <option value="last">Remember last mode</option>
            <option value="practice">Practice</option>
            <option value="performance">Performance</option>
          </select>
        </label>
      </Row>
      <Row id="view.camelot">
        <label>
          {label("view.camelot")}
          <select
            aria-label="Key notation"
            value={layout.camelot ? "wheel" : "musical"}
            onChange={(e) =>
              patch({ camelot: e.currentTarget.value === "wheel" })
            }
          >
            <option value="wheel">Camelot · 7A</option>
            <option value="musical">Musical · Dm</option>
          </select>
        </label>
      </Row>
      {desktop && (
        <>
          <Switch
            k="start_with_windows"
            checked={!!s.start_with_windows}
            change={(on) =>
              void issue("deck_setting", {
                setting: "start_with_windows",
                on,
              })
            }
          />
          <Switch
            k="keep_in_tray"
            checked={s.deck_settings.keep_in_tray}
            change={(on) =>
              void issue("deck_setting", {
                setting: "keep_in_tray",
                on,
              })
            }
          />
          {s.deck_settings.keep_in_tray ? (
            <Switch
              k="tray_ask"
              checked={s.deck_settings.tray_ask}
              change={(on) =>
                void issue("deck_setting", { setting: "tray_ask", on })
              }
            />
          ) : (
            <Switch
              k="confirm_close"
              checked={s.deck_settings.confirm_close}
              change={(on) =>
                void issue("deck_setting", {
                  setting: "confirm_close",
                  on,
                })
              }
            />
          )}
        </>
      )}
      <Line
        k="app.layout"
        action="Customize…"
        onClick={() => preview("Decks")}
      />
      {has("app.welcome") && (
        <Line k="app.welcome" action="Show…" onClick={() => show("welcome")} />
      )}
      {desktop && <Updates show={show} />}
      <h3>Accessibility</h3>
      <Line k="display.textSize" onClick={() => show("text")} />
      {has("visuals.limitFlashing") && <LimitFlashing />}
    </>
  );
}

function DeckOptions({ s, show }: Pick<Props, "s" | "show">) {
  const tabs = usePadTabs();
  const [editTabs, edit] = useState(false);
  return (
    <>
      <Row id="load.mode load.assisted load.start load.leadIn load.firstAtZero load.muted">
        <LoadOptions />
      </Row>
      <Row id="sync lock remember smart_load load.practicePlay solo_fader jog_breaks_sync">
        <DeckDefaults settings={s.deck_settings} />
      </Row>
      <Switch
        k="load.offMaster"
        id="load-off-master"
        checked={useSetting("load.offMaster")}
        change={(on) => setSetting("load.offMaster", on)}
      />
      <Switch
        k="match_loudness"
        id="match-loudness"
        checked={s.deck_settings.match_loudness ?? true}
        change={(on) =>
          issue("deck_setting", { setting: "match_loudness", on })
        }
      />
      <Switch
        k="snap_cue"
        id="snap-cue"
        checked={s.deck_settings.snap_cue ?? false}
        change={(on) => issue("deck_setting", { setting: "snap_cue", on })}
      />
      <Switch
        k="phrase_call"
        id="phrase-call"
        checked={!!s.deck_settings.phrase_call}
        change={(on) => issue("deck_setting", { setting: "phrase_call", on })}
      />
      <h3>
        {s.deck_settings.phrase_call
          ? "While paused, Previous and Next stop at"
          : "Previous and Next stop at"}
      </h3>
      {(
        [
          "stop_memory",
          "stop_hot",
          "stop_loops",
          "stop_sections",
          "stop_phrases",
          "stop_notes",
        ] as const
      ).map((setting) => (
        <Switch
          key={setting}
          k={setting}
          id={setting.replace("_", "-")}
          checked={s.deck_settings[setting] ?? true}
          change={(on) => issue("deck_setting", { setting, on })}
        />
      ))}
      {has("studio") && (
        <Row id="studio">
          <StemSettings settings={s.deck_settings} />
        </Row>
      )}
      <Line
        k="decks.padTabs"
        action="Edit…"
        status={tabs.map((k) => padNames[k]).join(", ") || "Active mode only"}
        onClick={() => edit(true)}
      />
      {editTabs && <PadTabsEditor close={() => edit(false)} />}
      <Line k="decks.jumpPads" action="Edit…" onClick={() => show("jumps")} />
    </>
  );
}

function AudioOptions({ s, show }: Pick<Props, "s" | "show">) {
  const output = s.view.board.output;
  return (
    <>
      <Row id="audio_outputs">
        <div className="settingLine">
          <span>
            {label("audio_outputs")}
            <small>{s.audio.detail}</small>
            <small>
              {s.audio.choice.main || "System default"} ·{" "}
              {s.audio.separate
                ? "Separate cue"
                : s.audio.choice.speaker_cue
                  ? "Speaker cue"
                  : "No headphone cue"}
            </small>
          </span>
          <button onClick={() => show("audio")}>Configure…</button>
        </div>
      </Row>
      {output && !output.legacy && (
        <Line k="audio.master" onClick={() => show("master")} />
      )}
    </>
  );
}

function ControllerOptions({ show }: Pick<Props, "show">) {
  return (
    <>
      <Row id="controller.policy controller.custom controller.ghosts controller.selectNext controller.pickup pickup.mode pickup.overrides pickup.curves">
        <PickupSettings />
      </Row>
      <Switch
        k="controller.smartSwap"
        id="controller-smart-swap"
        checked={useSetting("controller.smartSwap")}
        change={(on) => setSetting("controller.smartSwap", on)}
      />
      <Switch
        k="labs.controllerBack"
        id="controller-back-sources"
        checked={useSetting("labs.controllerBack")}
        change={(on) => setSetting("labs.controllerBack", on)}
      />
      <Line k="controller.settings" onClick={() => show("midi")} />
    </>
  );
}

function LibraryOptions({ s, show }: Pick<Props, "s" | "show">) {
  const enrich = useSetting("labs.enrichment");
  return (
    <>
      <Line
        k="library.folders"
        disabled={!!s.review}
        onClick={() => show("music")}
      />
      <Line
        k="library.linked"
        disabled={!!s.review}
        onClick={() => show("linked-libraries")}
      />
      <Line
        k="account.selecta"
        disabled={!!s.review}
        onClick={() => show("selecta")}
      />
      <Row id="analysis_bpm">
        <AnalysisBpm />
      </Row>
      <Row id="library.duplicates">
        <DuplicateSetting />
      </Row>
      <Row id="labs.enrichment">
        <div>
          <label>
            {label("labs.enrichment")}
            <input
              type="checkbox"
              data-id="library-enrichment"
              checked={enrich}
              onChange={(e) =>
                setSetting("labs.enrichment", e.currentTarget.checked)
              }
            />
          </label>
          <small>
            Clean up titles and credits, find covers and match Beatport
            releases. Music files stay unchanged.
          </small>
          {enrich && <EnrichmentSettings />}
        </div>
      </Row>
      {desktop && (
        <Row id="library.computers">
          <MyComputers />
        </Row>
      )}
    </>
  );
}

function RoomOptions({
  show,
  preload,
  onPreload,
}: Pick<Props, "show" | "preload" | "onPreload">) {
  return (
    <>
      <Row id="room.joinDecks">
        <JoinDecks />
      </Row>
      <Switch
        k="previews"
        id="auto-preview"
        checked={preload}
        change={onPreload}
      />
      <p>
        Hovering or selecting an unlocked track can send a short preview to
        everyone in the room. Private tracks are skipped.
      </p>
      <Switch
        k="room.shareCursor"
        checked={useSetting("room.shareCursor")}
        change={(on) => setSetting("room.shareCursor", on)}
      />
      <Switch
        k="room.showCursors"
        checked={useSetting("room.showCursors")}
        change={(on) => setSetting("room.showCursors", on)}
      />
      <Switch
        k="room.showAnnotations"
        checked={useSetting("room.showAnnotations")}
        change={(on) => setSetting("room.showAnnotations", on)}
      />
      <Switch
        k="room.allowCursors"
        checked={useSetting("room.allowCursors")}
        change={(on) => setSetting("room.allowCursors", on)}
      />
      {desktopSetup && (
        <Row id="room.startup">
          <StartupSettings />
        </Row>
      )}
      <Line k="voice.chat" onClick={() => show("voice")} />
      <Line k="vrdex.profile" onClick={() => show("vrdex")} />
    </>
  );
}

function PrivacyOptions({
  layout,
  patch,
  show,
  preload,
}: Pick<Props, "layout" | "patch" | "show" | "preload">) {
  return (
    <>
      {desktopSetup && (
        <details className="libraryPrivacy">
          <summary>What stays private in my library?</summary>
          <p>
            New tracks found in Music folders start private. One-time imports
            and linked libraries can be shared unless you lock them.
          </p>
          <p>
            A track lock also covers exact audio copies. A playlist lock
            protects its tracks and their copies throughout your library while
            they belong to the playlist. Separate track locks remain when you
            unlock the playlist. You can explicitly unlock an inherited copy
            with Unlock this version.
          </p>
          <p>
            Room previews are {preload ? "on" : "off"}. Private tracks skip
            previews. Choosing Share once and load sends audio for that load.
            Anyone in the room can record it.
          </p>
          <p>
            Your paired computers can still sync private playlists, markers and
            notes.
          </p>
        </details>
      )}
      {desktopSetup && <DiscordActivity />}
      {desktopSetup && analyticsConfigured && (
        <Row id="usage_analytics">
          <AnalyticsPreferences expanded />
        </Row>
      )}
      {(desktopSetup || analyticsConfigured) && (
        <Line k="usage_analytics" onClick={() => show("usage")} />
      )}
      <AssistantOptions />
      {has("agent") && (
        <>
          <Row id="agent">
            <AgentControl />
          </Row>
          <Switch
            k="view.agentMoves"
            checked={layout.agentMoves}
            change={(agentMoves) => patch({ agentMoves })}
          />
        </>
      )}
    </>
  );
}

function AdvancedOptions({ s, show }: Pick<Props, "s" | "show">) {
  return (
    <>
      <h3>Decks</h3>
      <Row id="live_eject">
        <DeckAdvanced settings={s.deck_settings} />
      </Row>
      {has("stem_cache") && (
        <Row id="stem_cache">
          <StemCache settings={s.deck_settings} />
        </Row>
      )}
      {!browserMusic.selectaMidi && (
        <>
          <h3>Controller</h3>
          <Line k="controller.midiLearn" onClick={() => show("mapping")} />
        </>
      )}
      {(has("display.headset") || has("app.setup")) && <h3>General</h3>}
      {has("display.headset") && (
        <Line k="display.headset" onClick={() => show("headset")} />
      )}
      {has("app.setup") && (
        <Line k="app.setup" action="Start…" onClick={() => show("setup")} />
      )}
      <LabSettings />
      <ResetAll />
    </>
  );
}

export function SettingsPage(props: Props) {
  switch (props.section) {
    case "general":
      return <GeneralOptions {...props} />;
    case "decks":
      return <DeckOptions {...props} />;
    case "audio":
      return <AudioOptions {...props} />;
    case "controller":
      return <ControllerOptions {...props} />;
    case "library":
      return <LibraryOptions {...props} />;
    case "recording":
      return <RecordingOptions {...props} />;
    case "rooms":
      return <RoomOptions {...props} />;
    case "privacy":
      return <PrivacyOptions {...props} />;
    case "advanced":
      return <AdvancedOptions {...props} />;
  }
}
