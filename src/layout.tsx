import { deckCounts, validSlots } from "./deck-order";
import { DockControls, ScreenOrder } from "./screen-order";
import { DragPreferences } from "./wave-tuning";
import { useVisibleSides } from "./deck-count";
import { PadTabsEditor } from "./pad-tabs";
import { localStorage } from "./window-storage.ts";
import { hues, letters, vocalHues, rulerHues } from "./room-colors";
import { chooseTheme, useDeckInks } from "./theme-session";
import { useDeskFit } from "./desk-fit";
import { ChooseColor } from "./choose-color";
import { colorValue, isHex, type Hex } from "./color-value";
import { transportValid, type Transport } from "./control-stats";
import { waveScales } from "./visible-audio";
import {
  createContext,
  useContext,
  useRef,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useState,
  type CSSProperties,
} from "react";
import { Icon, type Glyph } from "./icons";
import { complain } from "./api";
import { desktop } from "./computers";
import { rules, rows } from "./settings-registry";
import {
  accepts,
  bookKey,
  defaultValue,
  layoutKey,
  layoutPreset,
  presets,
  views,
  type Defaults,
} from "./settings-values";
import {
  followDesk,
  getSetting,
  savedKeys,
  seen,
  setSettings,
  subscribeSettings,
} from "./settings-store";
import { Reset, reset } from "./reset-setting";
import { keys, withKey } from "./shortcuts";
import type { WaveColor } from "./wave-painter";

export { views, presets };
export type View = (typeof views)[number];
export const viewName = { mix: "Split", stack: "Stacked", browse: "Browse" };
export const columnName = {
  artist: "Artist",
  bpm: "BPM",
  key: "Key",
  length: "Time",
  genre: "Genre",
  label: "Label",
  album: "Album",
  year: "Year",
  // Reuse the saved column key, width and sort order.
  comments: "Note",
  playlistNote: "Playlist note",
  colour: "Color",
  rating: "Rating",
  plays: "Plays",
  last: "Last played",
  date: "Date added",
  count: "Cue count",
  grouping: "Grouping",
  // Not "source", which was Source plays in a saved pane.
  from: "Source",
  kind: "Format",
  info: "Location",
};
export type Column = keyof typeof columnName;
export const columns = Object.keys(columnName) as Column[];
export const columnGroups = {
  Track: columns.slice(0, columns.indexOf("comments")),
  "Your info": columns.slice(
    columns.indexOf("comments"),
    columns.indexOf("from"),
  ),
  File: columns.slice(columns.indexOf("from")),
};
export const defaultFields = (
  defaultValue("browse.columns") as { fields: Column[] }
).fields;

type Hue = keyof typeof hues | Hex;
const waveColors: Record<WaveColor, string> = {
  "3band": "3 Band",
  "3band-classic": "3 Band classic",
  rgb: "RGB",
  deck: "Deck colour",
};
export type Layout = {
  [
    K in keyof Defaults as K extends `view.${infer Name}` ? Name : never
  ]: K extends `view.color${"A" | "B" | "C" | "D" | "E" | "F" | "G" | "H"}`
    ? Hue
    : K extends "view.vocalColor"
      ? keyof typeof vocalHues | Hex
      : K extends "view.barColor" | "view.needleColor"
        ? keyof typeof rulerHues | Hex
        : K extends "view.waveColor"
          ? WaveColor
          : K extends "view.transport"
            ? Transport
            : Defaults[K] extends { default: infer T }
              ? T
              : never;
};
export const layoutKeys = Object.keys(rules)
  .filter(
    (key) => key.startsWith("view.") && Object.hasOwn(rules[key], "default"),
  )
  .map((key) => key.slice(5) as keyof Layout);

/** What a saved or agent-set value may be, per key. */
export type Rule =
  | { type: "bool" }
  | { type: "deckOrder"; allowAuto: boolean }
  | { type: "number"; min?: number; max?: number; values?: readonly number[] }
  | { type: "choice"; values: readonly string[]; hex?: boolean };
export function layoutRule(k: keyof Layout): Rule {
  if (k === "deckSlots" || k === "waveSlots" || k === "channelSlots")
    return { type: "deckOrder", allowAuto: k !== "deckSlots" };
  const row = rules["view." + k];
  if (typeof row.default === "boolean") return { type: "bool" };
  if (typeof row.default === "string")
    return {
      type: "choice",
      values: row.values as readonly string[],
      hex: row.hex,
    };
  return {
    type: "number",
    min: row.min,
    max: row.max,
    values: row.values as readonly number[] | undefined,
  };
}
export function fits(k: keyof Layout, v: unknown) {
  const rule = layoutRule(k);
  if (rule.type === "bool") return typeof v === "boolean";
  if (rule.type === "deckOrder")
    return (rule.allowAuto && v === "auto") || validSlots(v);
  if (rule.type === "choice")
    return (rule.hex && isHex(v)) || rule.values.some((x) => x === v);
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  if (rule.values) return rule.values.includes(v);
  return !(v < (rule.min ?? -Infinity) || v > (rule.max ?? Infinity));
}
export const presetNames = {
  keyboard: "Keyboard & Mouse",
  controller: "Controller",
  practice: "Practice",
  review: "Review",
};
export type Preset = keyof typeof presetNames;
export const DisplayPreset = createContext<Preset>("keyboard");
const readPage = (preset: Preset, view: View, read: (key: string) => unknown) =>
  Object.fromEntries(
    layoutKeys.map((k) => [k, read(layoutKey(k, preset, view))]),
  ) as Layout;
export const presetDefaults = (preset: Preset, view: View) =>
  readPage(preset, view, defaultValue);
export const initial = Object.fromEntries(
  views.map((view) => [view, presetDefaults("keyboard", view)]),
) as Record<View, Layout>;
const own = "own ";
/** Nothing for review while it follows the view of the desk. */
function lastView(preset: Preset): View | undefined {
  try {
    const current =
      localStorage.getItem(bookKey(preset) + ".mode") ??
      JSON.parse(localStorage.getItem(bookKey(preset)) ?? "null")?.mode;
    // Up to 0.8.9 "stack" was saved for review without a choice.
    if (preset === "review")
      return views.find(
        (v) => current === own + v || (current === v && v !== "stack"),
      );
    if (views.includes(current)) return current;
  } catch {
    // Each preset can recover independently.
  }
  if (preset !== "review") return preset === "practice" ? "mix" : "stack";
}
/** True once: before the first colour chosen here or copied from Rekordbox. */
function firstWaveColor() {
  try {
    const first = !localStorage.getItem("selecta-wave-color");
    localStorage.setItem("selecta-wave-color", "chosen");
    return first;
  } catch {
    return false;
  }
}
/** Rekordbox's waveform colour, taken over once. Up to 0.8.0 every layout
 * saved "3band" by itself, so that alone was never a choice. */
export function copyWaveColor(
  found: string | null | undefined,
  now: WaveColor,
  patch: Update,
) {
  if (found && firstWaveColor() && now === "3band" && found === "rgb")
    patch({ waveColor: found }, true);
}
export type Update = (patch: Partial<Layout>, app?: boolean) => void;
// Even, so that two rows of decks each start on a whole pixel.
const scaled = (px: number) => `round(${px}px * var(--text-scale), 2px)`;
function lastPreset(): Preset {
  try {
    return (
      presets.find((p) => p === localStorage.getItem(layoutPreset)) ??
      "keyboard"
    );
  } catch {
    return "keyboard";
  }
}
// The view in use is window state. Its controls belong to the shared profile.
const pages = new Map<string, Layout>();
subscribeSettings(() => pages.clear());
function page(preset: Preset, view: View) {
  const key = preset + "." + view;
  let cached = pages.get(key);
  if (!cached) {
    cached = readPage(preset, view, getSetting);
    pages.set(key, cached);
  }
  return cached;
}
export function useLayout(reviewing = false, scale = 1) {
  const [selected, selectPreset] = useState(lastPreset);
  const preset = reviewing ? "review" : selected;
  const [modes, navigate] = useState(
    () =>
      Object.fromEntries(presets.map((p) => [p, lastView(p)])) as Record<
        Preset,
        View | undefined
      >,
  );
  const deskView = modes[selected] ?? "stack";
  const view = modes[preset] ?? deskView;
  useLayoutEffect(() => followDesk(selected), [selected]);
  const read = () => page(preset, view);
  const saved = useSyncExternalStore(subscribeSettings, read, read);
  const [expanded, expandLibrary] = useState(false);
  const layout = useDeskFit(saved, preset, selected, view, scale, expanded);
  useEffect(() => {
    try {
      localStorage.setItem(layoutPreset, selected);
      for (const p of presets)
        localStorage.setItem(
          bookKey(p) + ".mode",
          (modes[p] && p === "review" ? own : "") + (modes[p] ?? ""),
        );
    } catch {
      complain("Window preferences could not be saved");
    }
  }, [selected, modes]);
  const selectView = (mode: View) =>
    navigate((current) => ({
      ...current,
      [preset]: preset !== selected && mode === deskView ? undefined : mode,
    }));
  const resetView = () => {
    if (preset !== "review")
      return reset(
        layoutKeys
          .filter((k) => rules["view." + k].per === "page")
          .map((k) => layoutKey(k, preset, view)),
      );
    // All of review goes, so that every view is the desk's again.
    reset(savedKeys().filter((key) => /@review(\.|$)/.test(key)));
    navigate((current) => ({ ...current, review: undefined }));
  };
  const patchAt = (
    p: Preset,
    v: View,
    values: Partial<Layout>,
    app = false,
  ) => {
    if (
      !app &&
      Object.keys(values).some((k) => /^color[A-H]$|^vocalColor$/.test(k))
    )
      chooseTheme();
    if (values.waveColor && !app) firstWaveColor();
    setSettings(
      Object.fromEntries(
        Object.entries(values).map(([k, x]) => [layoutKey(k, p, v), x]),
      ),
      app,
    );
  };
  const patch: Update = (values, app) => {
    // A size set by hand, or hiding the library, ends the wide library.
    if (
      "height" in values ||
      "waveHeight" in values ||
      values.library === false
    )
      expandLibrary(false);
    patchAt(preset, view, values, app);
  };
  const setPrefs = (values: Record<string, unknown>) => {
    const next = checkPrefs(values);
    const at = next.preset ?? preset;
    const target = next.mode ?? modes[at] ?? deskView;
    checkRules(next.layout, page(at, target));
    if (next.preset) selectPreset(at);
    if (next.mode) navigate((current) => ({ ...current, [at]: target }));
    patchAt(at, target, next.layout);
    if (Object.keys(next.recording).length) setSettings(next.recording);
  };
  const inks = useDeckInks(layout);
  const style = {
    ...inks,
    "--space-scale": "var(--text-scale)",
    "--waves-h": scaled(layout.waveHeight),
    "--deck-overview": layout.overviewHeight + "cqh",
    "--mixer-w": scaled(layout.mixerWidth),
    "--desk-h": scaled(layout.height),
  } as CSSProperties;
  return {
    view,
    layout,
    patch,
    style,
    selectView,
    resetView,
    preset,
    selected,
    selectPreset,
    setPrefs,
    expandLibrary,
  };
}

export function ViewButtons({
  view,
  selectView,
}: {
  view: View;
  selectView: (mode: View) => void;
}) {
  return (
    <div role="group" aria-label="Workspace" className="views">
      {views.map((m) => (
        <button
          key={m}
          data-id={"view-" + m}
          aria-label={viewName[m] + " layout"}
          aria-pressed={m === view}
          onClick={() => selectView(m)}
        >
          <Icon name={m} size={17} />
          <span>{viewName[m]}</span>
        </button>
      ))}
    </div>
  );
}
export const panes = ["Decks", "Waves", "Mixer", "Library", "Review"] as const;
export type Pane = (typeof panes)[number];
export type ToggleKey = {
  [K in keyof Layout]: Layout[K] extends boolean ? K : never;
}[keyof Layout];
export const choices = Object.fromEntries(
  panes.map((pane) => [
    pane,
    rows.flatMap((row) =>
      "pane" in row && row.pane === pane ? [[row.field, row.label]] : [],
    ),
  ]),
) as Record<Pane, Array<[ToggleKey, string]>>;
const tabs: Record<Pane, Glyph> = {
  Decks: "mix",
  Waves: "waves",
  Mixer: "settings",
  Library: "library",
  Review: "takes",
};
export function LayoutPanel({
  allSettings,
  view,
  layout,
  patch,
  selectView,
  resetView,
  close,
  tab,
  go,
}: {
  allSettings: () => void;
  view: View;
  layout: Layout;
  patch: Update;
  selectView: (mode: View) => void;
  resetView: () => void;
  close: () => void;
  tab: Pane;
  go: (p: Pane) => void;
}) {
  const preset = useContext(DisplayPreset);
  const [left, dock] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const shown = useVisibleSides();
  useEffect(() => seen("layout." + tab), [tab]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]"))
        close();
    };
    // A press anywhere else closes the panel and still does its own job.
    const outside = (e: PointerEvent) => {
      const at = e.target as Element;
      if (
        e.button === 0 &&
        !panel.current!.contains(at) &&
        !at.closest(".layoutButton, dialog, [popover]")
      )
        close();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [close]);
  const swatches = (
    key:
      | `color${(typeof letters)[number]}`
      | "vocalColor"
      | "barColor"
      | "needleColor",
    label: string,
    palette: Record<string, string>,
  ) => {
    return (
      <div key={key} className="prefChoice">
        <div className="swatches" role="group" aria-label={label + " colour"}>
          <span>{label}</span>
          {Object.entries(palette).map(([c, color]) => (
            <button
              key={c}
              aria-label={label + " " + c}
              data-hint={c}
              aria-pressed={layout[key] === c}
              onClick={() => patch({ [key]: c })}
              style={{ background: color }}
            >
              {layout[key] === c && <Icon name="check" size={14} />}
            </button>
          ))}
          <ChooseColor
            label={label}
            color={colorValue(layout[key], palette)}
            selected={isHex(layout[key])}
            change={(hex) => patch({ [key]: hex })}
          />
        </div>
        <Reset name={layoutKey(key, preset, view)} />
      </div>
    );
  };
  return (
    <aside
      ref={panel}
      className={"preferences " + (left ? "left" : "")}
      aria-label="Customize layout"
    >
      <div className="line prefsHead">
        <button
          data-id="all-settings"
          data-hint={withKey("Settings", keys.settings)}
          onClick={allSettings}
        >
          <Icon name="settings" size={16} />
          All settings
        </button>
        <span className="grow" />
        <button
          className="bare"
          onClick={() => dock(!left)}
          aria-label="Move panel to the other side"
        >
          <Icon name="swap" />
        </button>
        <button
          className="bare"
          onClick={close}
          aria-label="Close layout settings"
          data-id="doneView"
        >
          <Icon name="close" size={19} />
        </button>
      </div>
      <ViewButtons view={view} selectView={selectView} />
      <div className="tabs">
        {panes.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => go(t)}
            data-id={"options-" + t}
          >
            <Icon name={tabs[t]} size={16} />
            {t}
          </button>
        ))}
      </div>
      <div className="prefBody">
        <DockControls {...{ layout, patch, tab, preset, view }} />
        {tab === "Decks" && (
          <>
            <div className="prefChoice">
              <div
                className="deckCounts"
                role="group"
                aria-label="Visible decks"
              >
                <span>Decks</span>
                {deckCounts.map((deckCount) => (
                  <button
                    key={deckCount}
                    data-id={"deck-count-" + deckCount}
                    type="button"
                    aria-pressed={layout.deckCount === deckCount}
                    onClick={() => patch({ deckCount })}
                  >
                    {deckCount}
                  </button>
                ))}
              </div>
              <Reset name="view.deckCount" />
            </div>
            <ScreenOrder {...{ layout, patch, tab, preset, view }} />
            <div className="prefChoice">
              {" "}
              <label>
                Deck height{" "}
                <input
                  type="range"
                  min={266}
                  max={750}
                  step={2}
                  disabled={layout.locked}
                  value={layout.height}
                  onChange={(e) => patch({ height: +e.target.value })}
                />
              </label>
              <Reset
                name={layoutKey("height", preset, view)}
                disabled={layout.locked}
              />
            </div>
            <div className="prefChoice">
              {" "}
              <label>
                Play and Cue
                <select
                  data-id="transport-style"
                  value={layout.transport}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (transportValid(v)) patch({ transport: v });
                  }}
                >
                  <option value="wide">Wide Play and compact Cue</option>
                  <option value="snap">Smart Snap above Play</option>
                  <option value="minimal">Play only</option>
                  <option value="traditional">Traditional rings</option>
                </select>
              </label>
              <Reset name={layoutKey("transport", preset, view)} />
            </div>
            <div className="prefChoice">
              {" "}
              <label>
                Time display
                <select
                  value={layout.times}
                  onChange={(e) => patch({ times: e.target.value })}
                >
                  <option value="both">Both</option>
                  <option value="elapsed">Elapsed</option>
                  <option value="remaining">Remaining</option>
                </select>
              </label>
              <Reset name={layoutKey("times", preset, view)} />
            </div>
            <div className="prefChoice">
              {" "}
              <label>
                Jump shortcuts
                <select
                  data-id="mark-position"
                  value={layout.markPosition}
                  disabled={!layout.marks}
                  onChange={(e) => patch({ markPosition: e.target.value })}
                >
                  <option value="time">Beside time</option>
                  <option value="pads">By pads</option>
                </select>
              </label>
              <Reset name={layoutKey("markPosition", preset, view)} />
            </div>
            {letters
              .slice(0, Math.max(layout.deckCount, shown.length))
              .map((side, i) =>
                swatches(`color${side}`, "Deck " + (i + 1), hues),
              )}
          </>
        )}
        {tab === "Mixer" && (
          <>
            <div className="prefChoice">
              {" "}
              <label>
                Mixer width
                <input
                  type="range"
                  min={325}
                  max={520}
                  step={2}
                  disabled={layout.locked}
                  value={layout.mixerWidth}
                  onChange={(e) => patch({ mixerWidth: +e.target.value })}
                />
              </label>
              <Reset
                name={layoutKey("mixerWidth", preset, view)}
                disabled={layout.locked}
              />
            </div>
            <div className="prefChoice">
              {" "}
              <label>
                Channel labels
                <select
                  aria-label="Channel labels"
                  data-id="channel-labels"
                  disabled={layout.values}
                  value={layout.values ? "full" : layout.knobLabels}
                  onChange={(e) => patch({ knobLabels: e.target.value })}
                >
                  <option value="shared">Between channels</option>
                  <option value="quiet">On hover or focus</option>
                  <option value="full">Every channel</option>
                </select>
              </label>
              <Reset name={layoutKey("knobLabels", preset, view)} />
            </div>
          </>
        )}
        {tab === "Waves" && (
          <>
            <div className="prefChoice">
              {" "}
              <label>
                Stack height
                <input
                  aria-label="Waveform height"
                  type="range"
                  min={84}
                  max={rules["view.waveHeight"].max}
                  disabled={layout.locked}
                  value={layout.waveHeight}
                  onChange={(e) => patch({ waveHeight: +e.target.value })}
                />
              </label>
              <Reset
                name={layoutKey("waveHeight", preset, view)}
                disabled={layout.locked}
              />
            </div>
            <div className="prefChoice">
              <label>
                Deck waveform height {layout.overviewHeight}%
                <input
                  aria-label="Deck waveform height"
                  aria-valuetext={layout.overviewHeight + "% of deck height"}
                  data-id="deck-wave-height"
                  type="range"
                  min={rules["view.overviewHeight"].min}
                  max={rules["view.overviewHeight"].max}
                  disabled={layout.locked || !layout.overview}
                  value={layout.overviewHeight}
                  onChange={(e) =>
                    patch({ overviewHeight: e.target.valueAsNumber })
                  }
                />
              </label>
              <Reset
                name={layoutKey("overviewHeight", preset, view)}
                disabled={layout.locked || !layout.overview}
              />
            </div>
            {(["playhead", "trackOffset"] as const).map((key) => {
              const rule = rules["view." + key];
              const head = key === "playhead";
              return (
                <div key={key} className="prefChoice">
                  <label>
                    {head ? "Playhead" : "Track info"} {layout[key]}%
                    {head ? "" : " back"}
                    <input
                      type="range"
                      aria-label={head ? "Playhead position" : rule.label}
                      aria-valuetext={
                        head
                          ? undefined
                          : layout[key] + "% back from the playhead"
                      }
                      min={rule.min}
                      max={rule.max}
                      value={layout[key]}
                      onChange={(e) => patch({ [key]: e.target.valueAsNumber })}
                      onDoubleClick={() =>
                        patch({ [key]: Number(defaultValue("view." + key)) })
                      }
                    />
                  </label>
                  <Reset name={layoutKey(key, preset, view)} />
                </div>
              );
            })}
            <div className="prefChoice">
              {" "}
              <label>
                Visible beats{" "}
                <select
                  value={layout.zoom}
                  onChange={(e) => patch({ zoom: +e.target.value })}
                >
                  {waveScales.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <Reset name={layoutKey("zoom", preset, view)} />
            </div>
            {swatches("barColor", "Bar", rulerHues)}
            {swatches("needleColor", "Playhead", rulerHues)}
            <div className="prefChoice">
              {" "}
              <label>
                Waveform colour
                <select
                  data-id="wave-color"
                  value={layout.waveColor}
                  onChange={(e) =>
                    patch({ waveColor: e.target.value as WaveColor })
                  }
                >
                  {Object.entries(waveColors).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <Reset name={layoutKey("waveColor", preset, view)} />
            </div>
            {swatches("vocalColor", "Vocal bar", vocalHues)}
            <DragPreferences />
          </>
        )}
        {tab !== "Decks" && (
          <ScreenOrder {...{ layout, patch, tab, preset, view }} />
        )}
        <Visibility tab={tab} view={view} layout={layout} patch={patch} />
      </div>
      <div className="line prefsEnd">
        <button
          className="bare"
          aria-pressed={layout.locked}
          onClick={() => patch({ locked: !layout.locked })}
        >
          <Icon name={layout.locked ? "lock" : "unlock"} />{" "}
          {layout.locked ? "Unlock sizes" : "Lock sizes"}
        </button>
        <button
          data-id="resetView"
          disabled={layout.locked && preset !== "review"}
          className="bare"
          onClick={resetView}
        >
          <Icon name="reset" />
          Reset {preset === "review" ? presetNames.review : viewName[view]}
        </button>
        <span className="grow" />
        <button className="primary" onClick={close}>
          Done
        </button>
      </div>
    </aside>
  );
}

export function Visibility({
  view,
  tab,
  layout,
  patch,
}: {
  view: View;
  tab: Pane;
  layout: Layout;
  patch: Update;
}) {
  const preset = useContext(DisplayPreset);
  const [editTabs, edit] = useState(false);
  return (
    <>
      {choices[tab]
        // Only the desktop app measures its sound.
        .filter(([k]) => (k !== "loadMeter" && k !== "jogBadge") || desktop())
        .filter(
          ([k]) =>
            !(
              (k === "mirror" || k === "flipRows") &&
              layout.deckOrder === "custom"
            ),
        )
        .filter(
          ([k]) => k !== "alphabetical" || !validSlots(layout.channelSlots),
        )
        .map(([k, label]) => (
          <div className="prefChoice" key={k}>
            <Toggle k={k} label={label} layout={layout} patch={patch} />
            {k === "widePads" && (
              <button
                className="bare padOrderLink"
                data-id="edit-wide-pad-tabs"
                onClick={() => edit(true)}
              >
                Edit tabs…
              </button>
            )}
            <Reset name={layoutKey(k, preset, view)} />
          </div>
        ))}
      {editTabs && <PadTabsEditor close={() => edit(false)} />}
    </>
  );
}
/** One show/hide switch for the current view. */
export function Toggle({
  k,
  label,
  note,
  layout,
  patch,
}: {
  k: ToggleKey;
  label: string;
  note?: string;
  layout: Layout;
  patch: Update;
}) {
  return (
    <label>
      {label}
      {note && <small>{note}</small>}
      <input
        type="checkbox"
        data-id={"pref-" + k}
        checked={layout[k]}
        onChange={() => patch({ [k]: !layout[k] })}
      />
    </label>
  );
}

/** Window preferences an agent reads and sets as `view.<key>`: the current
 * page of the current layout, plus the page and the layout preset. */
export function prefRows(layout: Layout, view: View, preset: Preset) {
  // Labels and sections from the Settings registry or the Layout panel.
  const row = (key: string, rule: Rule, value: unknown) => {
    const listed = rules["view." + key];
    return {
      key: "view." + key,
      label: listed?.label,
      section: listed?.section ?? "view",
      // The DJ's own view of agent moves: only Full may hide it.
      level: key === "agentMoves" ? ("full" as const) : ("play" as const),
      ...rule,
      value,
    };
  };
  return [
    row("mode", { type: "choice", values: views }, view),
    row("preset", { type: "choice", values: chosenPresets }, preset),
    ...layoutKeys.map((k) => row(k, layoutRule(k), layout[k])),
    ...recordingKeys.map((key) => {
      const listed = rules[key];
      return {
        key,
        label: listed.label,
        section: "recording",
        level: "full" as const,
        ...(key === "record.minimumBars"
          ? { type: "number", min: listed.min, max: listed.max }
          : { type: "bool" }),
        value: getSetting(key),
      };
    }),
  ];
}
const recordingKeys = [
  "record.minimumBars",
  "record.repeats",
  "record.review",
] as const;
/** Checks every value first; throws naming the first that does not fit. */
export function checkPrefs(values: Record<string, unknown>) {
  const out: {
    layout: Partial<Layout>;
    mode?: View;
    preset?: Preset;
    recording: Record<string, unknown>;
  } = {
    layout: {},
    recording: {},
  };
  for (const [name, v] of Object.entries(values)) {
    if (recordingKeys.some((k) => k === name)) {
      if (!accepts(name, v))
        throw Error(name + " does not fit. See GET /settings");
      out.recording[name] = v;
      continue;
    }
    const k = name.replace(/^view\./, "");
    if (k === "mode" && views.some((m) => m === v)) out.mode = v as View;
    else if (k === "preset" && chosenPresets.some((p) => p === v))
      out.preset = v as Preset;
    else if (layoutKeys.some((x) => x === k) && fits(k as keyof Layout, v))
      Object.assign(out.layout, { [k]: v });
    else if (k === "mode" || k === "preset" || layoutKeys.some((x) => x === k))
      throw Error(name + " does not fit. See GET /settings");
    else throw Error("Unknown setting " + name + ". See GET /settings");
  }
  return out;
}
/** Review opens with a recording, never by choice. */
const chosenPresets = presets.filter((p) => p !== "review");
const sizes = [
  "height",
  "mixerWidth",
  "waveHeight",
  "overviewHeight",
  "masterMonitorWidth",
  "visualsMonitorWidth",
  "monitorColumnWidth",
] as const;
/** What the Layout panel enforces by disabling its controls. */
export function checkRules(change: Partial<Layout>, page: Layout) {
  const after = { ...page, ...change };
  if (after.locked && sizes.some((k) => k in change && change[k] !== page[k]))
    throw Error("Sizes are locked. Send view.locked false first");
}
