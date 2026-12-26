import { desktopSetup } from "./first-run";
import { StartupSettings } from "./startup-room";
import { analyticsConfigured } from "./analytics-ui";
import { DuplicateSetting } from "./playlist-duplicates";
import { useEffect, useState, type ReactNode } from "react";
import {
  clock,
  db,
  hasInputs,
  issue,
  onSettingsChanged,
  send,
  type Snapshot,
} from "./api";
import { LoadOptions, PickupSettings } from "./pickup-settings";
import {
  DeckAdvanced,
  DeckDefaults,
  StemCache,
  StemSettings,
} from "./deck-settings";
import {
  choices,
  panes,
  Toggle,
  type Layout,
  type Pane,
  type ToggleKey,
  type Update,
} from "./layout";
import { pointOut, Pop } from "./widgets";
import { browserMusic } from "./browser-music";
import { Icon } from "./icons";
import { on, type Flag } from "./flags";
import { AgentControl } from "./agent-control";
import type { useRecordingFormat } from "./recordings";
import { minutesLeft } from "./recording-space";
import { modes, updateStatus } from "./updates";
import { labFeatures, type LabFeature } from "./lab-options";
import {
  search,
  sections,
  settings,
  type Panel,
  type Section,
  type Setting,
} from "./settings-registry";
import "./settings.css";
import { LabSettings } from "./lab-settings";
import { MyComputers } from "./my-computers";

export type SettingsSection = Section;
type Show = (panel: Exclude<Panel, "layout"> | "updates") => void;
type Props = {
  s: Snapshot;
  section: SettingsSection;
  /** The setting to show first. */
  at?: string;
  select: (section: SettingsSection) => void;
  close: () => void;
  preview: (pane: Pane) => void;
  show: Show;
  layout: Layout;
  patch: Update;
  preload: boolean;
  onPreload: (value: boolean) => void;
  recording: ReturnType<typeof useRecordingFormat>;
  notice: string;
};

const desktop = "__TAURI_INTERNALS__" in window;
const byKey = new Map(settings.map((x) => [x.key, x]));
const label = (key: string) => byKey.get(key)?.label ?? key;
// Layout switches and labs keep their labels where they are drawn.
export type Found = Setting & { field?: ToggleKey; pane?: Pane };
const extra: Found[] = [
  ...panes.flatMap((pane) =>
    choices[pane].map(([field, text]) => ({
      key: "view." + field,
      label: text,
      words: pane + " layout show hide",
      section: "general" as const,
      field,
      pane,
    })),
  ),
  ...(Object.keys(labFeatures) as LabFeature[]).map((f) => ({
    key: "labs." + f,
    label: labFeatures[f].name,
    words: labFeatures[f].description + " labs experiment",
    section: "library" as const,
    advanced: true,
    desktop: labFeatures[f].desktop,
  })),
];
const shown = (x: Setting) =>
  (desktop || !x.desktop) && (!x.flag || on(x.flag as Flag));
/** Everything a search can find. Only one close question applies at a time,
 * so the other has no row. */
export const findable = (keepInTray: boolean): Found[] =>
  [...settings, ...extra].filter(
    (x) => shown(x) && x.key !== (keepInTray ? "confirm_close" : "tray_ask"),
  );
export const place = (x: Found) =>
  x.pane
    ? "Layout › " + x.pane
    : x.advanced
      ? "Advanced"
      : sections.find(([key]) => key === x.section)?.[1];
/** The Customize tab for a setting that opens it. */
export const layoutTab = (x: Setting): Pane =>
  x.key === "view.waveColor" ? "Waves" : "Decks";

/** One setting on the page. `id` lists its keys; the first names it for
 * agents and every one is a search target. */
function Row({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div className="settingRow" data-id={id.split(" ")[0]} data-keys={id}>
      {children}
    </div>
  );
}
/** A row that opens a dialog, with its current state. */
function Line({
  k,
  status,
  action = "Open…",
  disabled,
  onClick,
}: {
  k: string;
  status?: ReactNode;
  action?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Row id={k}>
      <div className="settingLine">
        <span>
          {label(k)}
          {status && <small>{status}</small>}
        </span>
        <button disabled={disabled} onClick={onClick}>
          {action}
        </button>
      </div>
    </Row>
  );
}
function Switch({
  k,
  id,
  checked,
  change,
}: {
  k: string;
  id?: string;
  checked: boolean;
  change: (on: boolean) => void;
}) {
  return (
    <Row id={k}>
      <label>
        {label(k)}
        <input
          type="checkbox"
          data-id={id}
          checked={checked}
          onChange={(e) => change(e.currentTarget.checked)}
        />
      </label>
    </Row>
  );
}
function Updates({ show }: { show: Show }) {
  const [policy, set] = useState<string>();
  useEffect(() => {
    const read = () =>
      void updateStatus().then(
        (u) => set(modes[u.policy][0]),
        () => set(undefined),
      );
    read();
    // An agent may change the policy.
    return onSettingsChanged(read);
  }, []);
  return <Line k="updates" status={policy} onClick={() => show("updates")} />;
}

function RecordingOptions({ s, recording: r }: Pick<Props, "s" | "recording">) {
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
          <p>
            Starts with the first sound and ends after five quiet minutes.
            Turning this off saves your current recording.
          </p>
        </>
      )}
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
          <p>
            {hasInputs(s.audio)
              ? "Only WAV captures your line or microphone input. "
              : ""}
            Replay needs the original tracks. WAV leaves out headphone cue.
          </p>
        </Row>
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
      {s.record && <p>Changes apply to your next recording.</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Results({
  query,
  keepInTray,
  layout,
  patch,
  go,
}: {
  query: string;
  keepInTray: boolean;
  layout: Layout;
  patch: Update;
  go: (x: Setting) => void;
}) {
  const found = search(query, findable(keepInTray));
  if (!found.length) return <p>No setting matches.</p>;
  return (
    <ul className="settingsResults">
      {found.map((x) => (
        <li key={x.key}>
          {x.field ? (
            <Toggle
              k={x.field}
              label={x.label}
              note="This view"
              layout={layout}
              patch={patch}
            />
          ) : (
            <button
              className="bare"
              data-id={"find-" + x.key}
              onClick={() => go(x)}
            >
              {x.open ? (
                x.label + "…"
              ) : (
                <>
                  <small>{place(x)} ›</small> {x.label}
                </>
              )}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Settings({
  s,
  section,
  at,
  select,
  close,
  show,
  preview,
  layout,
  patch,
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
  const [query, find] = useState("");
  const [target, aim] = useState(at);
  // Focus goes back where it was when Settings closes.
  const [back] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => back?.focus(), [back]);
  useEffect(() => {
    // Ctrl+F searches settings instead of opening the page find bar.
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".settingsFind")?.focus();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  useEffect(() => {
    if (!target) return;
    aim(undefined);
    const row = document.querySelector<HTMLElement>(
      `.settingsBody [data-keys~="${target}"]`,
    );
    if (!row) return;
    // A row can hold several settings: find this one by its label.
    const name = [...settings, ...extra].find((x) => x.key === target)?.label;
    const spot =
      Array.from(row.querySelectorAll<HTMLElement>("label")).find(
        (l) => name && l.textContent?.includes(name),
      ) ?? row;
    pointOut(spot);
  }, [target, section]);
  function go(x: Setting) {
    if (x.open === "layout") preview(layoutTab(x));
    else if (x.open) show(x.open);
    else {
      find("");
      select(x.advanced ? "advanced" : x.section);
      aim(x.key);
    }
  }
  const has = (key: string) => shown(byKey.get(key)!);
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
          <input
            type="search"
            className="settingsFind"
            data-id="settings-search"
            aria-label="Search settings"
            placeholder="Search"
            value={query}
            onChange={(e) => find(e.currentTarget.value)}
            onKeyDown={(e) => {
              // Escape clears the search first, then closes Settings.
              if (e.key === "Escape" && query) {
                e.preventDefault();
                find("");
              }
            }}
          />
          {sections.map(([key, name, icon]) => (
            <button
              key={key}
              data-id={"settings-" + key}
              className="bare"
              aria-current={section === key && !query ? "page" : undefined}
              onClick={() => {
                find("");
                select(key);
              }}
            >
              <Icon name={icon} size={18} />
              {name}
            </button>
          ))}
        </nav>
        <section
          key={query ? "search" : section}
          className="settingsBody"
          aria-labelledby="sectionTitle"
        >
          <h2 id="sectionTitle">
            {query ? "Search" : sections.find(([key]) => section === key)?.[1]}
          </h2>
          {query && (
            <Results
              query={query}
              keepInTray={s.deck_settings.keep_in_tray}
              layout={layout}
              patch={patch}
              go={go}
            />
          )}
          {!query && section === "general" && (
            <>
              <Line k="display.textSize" onClick={() => show("text")} />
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
                  <p>Opens in the tray, without sound.</p>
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
                status="Opens beside the desk"
                action="Customize…"
                onClick={() => preview("Decks")}
              />
              {desktop && <Updates show={show} />}
            </>
          )}
          {!query && section === "decks" && (
            <>
              <Row id="load.mode load.start load.firstAtZero load.muted">
                <LoadOptions smart={s.deck_settings.smart_load} />
              </Row>
              <Row id="sync lock remember smart_load">
                <DeckDefaults settings={s.deck_settings} />
              </Row>
              {has("studio") && (
                <Row id="studio">
                  <StemSettings settings={s.deck_settings} />
                </Row>
              )}
              <Line
                k="decks.jumpPads"
                action="Edit…"
                onClick={() => show("jumps")}
              />
            </>
          )}
          {!query && section === "audio" && (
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
                          : "Shared output"}
                    </small>
                  </span>
                  <button onClick={() => show("audio")}>Configure…</button>
                </div>
              </Row>
              {output && !output.legacy && (
                <Line k="audio.master" onClick={() => show("master")} />
              )}
            </>
          )}
          {!query && section === "controller" && (
            <>
              <Row id="controller.policy controller.ghosts controller.pickup">
                <PickupSettings />
              </Row>
              <Line
                k="controller.settings"
                status="Ports, lights and jog"
                onClick={() => show("midi")}
              />
            </>
          )}
          {!query && section === "library" && (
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
              <Row id="library.duplicates">
                <DuplicateSetting />
              </Row>
              {desktop && (
                <Row id="library.computers">
                  <MyComputers />
                </Row>
              )}
            </>
          )}
          {!query && section === "recording" && (
            <RecordingOptions s={s} recording={recording} />
          )}
          {!query && section === "rooms" && (
            <>
              <Switch
                k="previews"
                id="auto-preview"
                checked={preload}
                change={onPreload}
              />
              <p>
                Hovering a track shares a short preview. Private tracks stay
                locked.
              </p>
              {desktopSetup && (
                <Row id="room.startup">
                  <StartupSettings />
                </Row>
              )}
              <Line k="voice.chat" onClick={() => show("voice")} />
              <Line k="vrdex.profile" onClick={() => show("vrdex")} />
            </>
          )}
          {!query && section === "privacy" && (
            <>
              {(desktopSetup || analyticsConfigured) && (
                <Line k="usage_analytics" onClick={() => show("usage")} />
              )}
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
          )}
          {!query && section === "advanced" && (
            <>
              <h3>Decks</h3>
              <Row id="seek_timeout_ms live_eject">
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
                  <Line
                    k="controller.midiLearn"
                    onClick={() => show("mapping")}
                  />
                </>
              )}
              <h3>Library</h3>
              <Switch
                k="view.readAhead"
                id="local-preload"
                checked={layout.readAhead}
                change={(readAhead) => patch({ readAhead })}
              />
              <p>Prepares selected and nearby tracks in solo mode.</p>
              {(has("display.headset") || has("app.setup")) && <h3>General</h3>}
              {has("display.headset") && (
                <Line k="display.headset" onClick={() => show("headset")} />
              )}
              {has("app.setup") && (
                <Line
                  k="app.setup"
                  action="Start…"
                  onClick={() => show("setup")}
                />
              )}
              <Row
                id={(Object.keys(labFeatures) as LabFeature[])
                  .map((f) => "labs." + f)
                  .join(" ")}
              >
                <LabSettings />
              </Row>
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
