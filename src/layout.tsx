import { deckCounts } from "./deck-order";
import { transportDefault, transports, transportValid } from "./control-stats";
import { waveScales } from "./visible-audio";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import { Icon, type Glyph } from "./icons";
import { complain } from "./api";
import { desktop } from "./computers";
import { settings } from "./settings-registry";
import type { WaveColor } from "./wave-painter";

export const views = ["stack", "mix", "browse"] as const;
export type View = (typeof views)[number];
export const viewName = { mix: "Split", stack: "Stacked", browse: "Browse" };
export const columnName = {
  artist: "Artist",
  key: "Key",
  bpm: "BPM",
  plays: "Plays",
  length: "Time",
  album: "Album",
  genre: "Genre",
  rating: "Rating",
  date: "Date added",
  last: "Last played",
  label: "Label",
  mix: "Mix",
  year: "Year",
  comments: "Comments",
  file: "File",
  kind: "Format",
  bitrate: "Bitrate",
  sample: "Sample rate",
  size: "Size",
  composer: "Composer",
  remixer: "Remixer",
  grouping: "Grouping",
  number: "Track no.",
  disc: "Disc",
  colour: "Color",
  cue: "Cue",
  drop: "Drop",
  edit: "Edit ID",
  local: "Local plays",
  source: "Source plays",
  count: "Cue count",
  info: "Location",
};
export type Column = keyof typeof columnName;
export const columns = Object.keys(columnName) as Column[];

export const hues = {
  Lagoon: "#39dce2",
  Tangerine: "#ff9853",
  Jade: "#61e3a2",
  Violet: "#bd9aff",
  Rose: "#ff738d",
  Gold: "#ffd265",
  Ice: "#77afff",
  Orchid: "#f093e8",
};
type Hue = keyof typeof hues;
const waveColors: Record<WaveColor, string> = {
  "3band": "3 Band",
  "3band-classic": "3 Band classic",
  rgb: "RGB",
  deck: "Deck colour",
};
const defaults = {
  agentMoves: true,
  loadMeter: true,
  height: 430,
  locked: false,
  mixerWidth: 390,
  zoom: 8,
  waveHeight: 194,
  playhead: 50,
  camelot: true,
  values: false,
  knobLabels: "shared",
  pads: true,
  parts: true,
  detail: true,
  overview: true,
  waveColor: "3band" as WaveColor,
  fitQuiet: true,
  ruler: true,
  trackPhrases: true,
  longBars: true,
  phrases: false,
  half: false,
  markers: true,
  autoCues: true,
  times: "both",
  mirror: false,
  flipRows: false,
  alphabetical: false,
  colorA: "Lagoon" as Hue,
  colorB: "Tangerine" as Hue,
  colorC: "Violet" as Hue,
  colorD: "Jade" as Hue,
  colorE: "Rose" as Hue,
  colorF: "Gold" as Hue,
  colorG: "Ice" as Hue,
  colorH: "Orchid" as Hue,
  deckCount: 4,
  pitch: true,
  loop: false,
  jump: false,
  sync: true,
  keyLock: true,
  marks: true,
  markPosition: "time",
  dropCount: true,
  guidance: false,
  link: true,
  quantize: false,
  swap: false,
  mixer: true,
  eq: true,
  color: true,
  beatFx: true,
  knobs: true,
  phones: true,
  cross: true,
  vu: true,
  gain: true,
  readAhead: true,
  filters: true,
  dense: true,
  labels: true,
  keys: false,
  transport: transportDefault(),
  library: true,
  artist: true,
  key: true,
  bpm: true,
  drop: true,
  edit: false,
  moves: true,
  measurements: true,
};
export type Layout = typeof defaults;
/** What a saved or agent-set value may be, per key. */
export type Rule =
  | { type: "bool" }
  | { type: "number"; min?: number; max?: number; values?: readonly number[] }
  | { type: "choice"; values: readonly string[] };
const ranges: Partial<Record<keyof Layout, [number, number]>> = {
  height: [266, 750],
  mixerWidth: [325, 520],
  playhead: [10, 90],
  waveHeight: [84, 360],
};
const textChoices: Partial<Record<keyof Layout, readonly string[]>> = {
  knobLabels: ["shared", "quiet", "full"],
  transport: transports,
  markPosition: ["time", "pads"],
  times: ["both", "elapsed", "remaining"],
  waveColor: Object.keys(waveColors),
};
export function layoutRule(k: keyof Layout): Rule {
  if (/^color[A-H]$/.test(k))
    return { type: "choice", values: Object.keys(hues) };
  if (textChoices[k]) return { type: "choice", values: textChoices[k] };
  if (k === "deckCount") return { type: "number", values: deckCounts };
  if (k === "zoom") return { type: "number", values: waveScales };
  if (typeof defaults[k] === "boolean") return { type: "bool" };
  const [min, max] = ranges[k] ?? [];
  return { type: "number", min, max };
}
export function fits(k: keyof Layout, v: unknown) {
  const rule = layoutRule(k);
  if (rule.type === "bool") return typeof v === "boolean";
  if (rule.type === "choice") return rule.values.some((x) => x === v);
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  if (rule.values) return rule.values.includes(v);
  return !(v < (rule.min ?? -Infinity) || v > (rule.max ?? Infinity));
}
export const layoutKeys = Object.keys(defaults) as (keyof Layout)[];
type Book = { mode: View; pages: Record<View, Layout> };
export const initial: Record<View, Layout> = {
  mix: defaults,
  stack: {
    ...defaults,
    height: 330,
    waveHeight: 144,
    zoom: 16,
    mixerWidth: 390,
  },
  browse: {
    ...defaults,
    height: 306,
    detail: false,
    marks: false,
    jump: false,
    dropCount: false,
    eq: false,
    color: false,
    phones: false,
    pitch: false,
    labels: false,
    dense: true,
    edit: true,
  },
};
const locationKey = "selecta-desktop.desk.2";
export const presetNames = {
  keyboard: "Keyboard & Mouse",
  controller: "Controller",
  practice: "Practice",
  review: "Review",
};
export type Preset = keyof typeof presetNames;
export const presets = Object.keys(presetNames) as Preset[];
export const DisplayPreset = createContext<Preset>("keyboard");
const presetKey = locationKey + ".preset";
const bookKey = (p: Preset) =>
  p === "keyboard" ? locationKey : locationKey + "." + p;
export function presetDefaults(preset: Preset, view: View): Layout {
  const base = { ...initial[view] };
  switch (preset) {
    case "keyboard":
      return base;
    case "controller":
      return {
        ...base,
        pads: true,
        pitch: false,
      };
    case "practice":
      return { ...base, keys: true, phrases: true, guidance: true };
    case "review":
      return {
        ...base,
        waveHeight: 238,
        pads: false,
        pitch: false,
        moves: true,
        measurements: true,
        phrases: true,
      };
  }
}
function read(preset: Preset): Book {
  const book: Book = {
    mode: preset === "practice" ? "mix" : "stack",
    pages: {
      stack: presetDefaults(preset, "stack"),
      mix: presetDefaults(preset, "mix"),
      browse: presetDefaults(preset, "browse"),
    },
  };
  try {
    const saved = JSON.parse(localStorage.getItem(bookKey(preset)) || "null");
    if (!saved || !views.includes(saved.mode)) return book;
    book.mode = saved.mode;
    for (const m of views) {
      const savedPage = saved.pages?.[m];
      if (!savedPage) continue;
      const checked = { ...book.pages[m] };
      for (const k of Object.keys(checked) as Array<keyof Layout>) {
        const v = savedPage[k];
        if (typeof v !== typeof checked[k] || !fits(k, v)) continue;
        Object.assign(checked, { [k]: v });
      }
      // Early builds stored the stack and deck controls as a single height.
      if (m === "stack" && typeof savedPage.locked !== "boolean") {
        if (checked.height === 560 && checked.waveHeight === 194) {
          checked.height = initial.stack.height;
          checked.waveHeight = initial.stack.waveHeight;
        } else if (checked.detail) {
          checked.height = Math.max(
            266,
            checked.height - checked.waveHeight - 2,
          );
        }
      }
      // The first Controller preset saved hidden banks even when untouched.
      if (preset === "controller" && !saved.padLayout) {
        checked.pads = true;
        if (m === "stack" && checked.height === 280)
          checked.height = initial.stack.height;
      }
      book.pages[m] = checked;
    }
  } catch {
    /* Use a working layout if the settings file is unreadable. */
  }
  return book;
}
/** Before RGB, each view had its own 3 bands checkbox. Off in any of them
 * means Deck colour in all, until a waveform colour is saved. */
function bandsOff() {
  const pages = presets.flatMap((p) => {
    try {
      const saved = JSON.parse(localStorage.getItem(bookKey(p)) || "null");
      return views.map((m) => saved?.pages?.[m]);
    } catch {
      return [];
    }
  });
  return (
    pages.some((page) => page?.frequency === false) &&
    pages.every((page) => page?.waveColor === undefined)
  );
}
export type Update = (patch: Partial<Layout>) => void;
// Sizes follow text size and the saved layout, never the window. A smaller
// window takes room from the library first, then the lanes (style.css).
const scaled = (px: number) => "calc(" + px + "px * var(--text-scale))";
function lastPreset(): Preset {
  try {
    return (
      presets.find((p) => p === localStorage.getItem(presetKey)) ?? "keyboard"
    );
  } catch {
    return "keyboard";
  }
}
/** Not layout: one value for every preset and view. */
const sharedKeys = [
  "deckCount",
  "camelot",
  "quantize",
  "waveColor",
  "readAhead",
  "agentMoves",
  "loadMeter",
] as const;
export function useLayout(reviewing = false) {
  const [chosen, selectPreset] = useState(lastPreset);
  const preset = reviewing ? "review" : chosen;
  const [books, write] = useState(() => {
    const all = {
      keyboard: read("keyboard"),
      controller: read("controller"),
      practice: read("practice"),
      review: read("review"),
    };
    // Older builds kept some shared values per page: start every page from
    // the page last in use, so a value turned off there stays off.
    const last = all[lastPreset()];
    const page = last.pages[last.mode];
    const values = Object.fromEntries(sharedKeys.map((k) => [k, page[k]]));
    if (bandsOff()) values.waveColor = "deck";
    for (const p of presets)
      for (const m of views) Object.assign(all[p].pages[m], values);
    return all;
  });
  const book = books[preset];
  useEffect(() => {
    try {
      localStorage.setItem(presetKey, chosen);
      for (const p of presets)
        localStorage.setItem(
          bookKey(p),
          JSON.stringify(
            p === "controller" ? { ...books[p], padLayout: 1 } : books[p],
          ),
        );
    } catch {
      complain("Window preferences could not be saved");
    }
  }, [books, chosen]);
  const view = book.mode;
  // These follow the Keyboard & Mouse page across every preset and view.
  const shared = books.keyboard.pages[books.keyboard.mode];
  const layout = useMemo(
    () => ({
      ...book.pages[view],
      ...Object.fromEntries(sharedKeys.map((k) => [k, shared[k]])),
    }),
    [book, view, shared],
  );
  // One write: the page shown in `at`, or `page` there, which becomes shown.
  const patchAt = (
    at: Preset,
    page: View | undefined,
    values: Partial<Layout>,
  ) =>
    write((previous) => {
      const next = { ...previous };
      const target = page ?? previous[at].mode;
      for (const p of presets) {
        const current = previous[p];
        const pages = { ...current.pages };
        for (const key of views) {
          pages[key] = {
            ...pages[key],
            ...(p === at && key === target ? values : {}),
            ...(p === at && values.locked !== undefined
              ? { locked: values.locked }
              : {}),
            ...Object.fromEntries(
              sharedKeys.flatMap((k) =>
                values[k] === undefined ? [] : [[k, values[k]]],
              ),
            ),
          };
        }
        next[p] = { ...current, pages, mode: p === at ? target : current.mode };
      }
      return next;
    });
  const patch: Update = (values) => patchAt(preset, undefined, values);
  const selectView = (mode: View) =>
    write((b) => ({ ...b, [preset]: { ...b[preset], mode } }));
  /** An agent's `view.*` values, checked, then applied in one write to the
   * preset and page they name, so a preset change and a zoom land together. */
  const setPrefs = (values: Record<string, unknown>) => {
    const next = checkPrefs(values);
    const at = next.preset ?? preset;
    const page = books[at].pages[next.mode ?? books[at].mode];
    checkRules(next.layout, { ...page, ...shared });
    if (next.preset) selectPreset(next.preset);
    patchAt(at, next.mode, next.layout);
  };
  const style = {
    "--a": hues[layout.colorA],
    "--b": hues[layout.colorB],
    "--c": hues[layout.colorC],
    "--d": hues[layout.colorD],
    "--e": hues[layout.colorE],
    "--f": hues[layout.colorF],
    "--g": hues[layout.colorG],
    "--h": hues[layout.colorH],
    "--space-scale": "var(--text-scale)",
    "--waves-h": scaled(layout.waveHeight),
    "--mixer-w": scaled(layout.mixerWidth),
    "--desk-h": scaled(layout.height),
  } as CSSProperties;
  return {
    view,
    layout,
    patch,
    style,
    selectView,
    preset,
    selectPreset,
    setPrefs,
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
export const choices: Record<Pane, Array<[ToggleKey, string]>> = {
  Decks: [
    ["pitch", "Tempo fader"],
    ["sync", "Show Sync and Master"],
    ["keyLock", "Show Key lock"],
    ["pads", "Performance pads"],
    ["parts", "Track parts and dual decks"],
    ["loop", "Separate loop control"],
    ["jump", "Separate phrase jump"],
    ["marks", "Jump to cue and drop"],
    ["dropCount", "Drop distance"],
    ["guidance", "Double countdown"],
    ["link", "Save a pair of marks"],
    ["quantize", "Quantize button"],
    ["keys", "Shortcut hints"],
    ["labels", "Toolbar labels"],
    ["loadMeter", "Sound load meter in the bottom bar"],
    ["mirror", "Swap left and right decks"],
    ["flipRows", "Swap top and bottom decks"],
  ],
  Waves: [
    ["overview", "Whole track"],
    ["detail", "Moving waveform"],
    ["ruler", "Beatgrid"],
    ["trackPhrases", "Phrase and drop numbers"],
    ["half", "Upper half only"],
    ["phrases", "Phrase lineup · 16 and 64 beats"],
    ["longBars", "Highlight 64-beat phrases"],
    ["markers", "Cue and memory markers"],
    ["autoCues", "Phrase marker diamonds"],
    ["fitQuiet", "Enlarge quieter waveforms"],
  ],
  Mixer: [
    ["mixer", "Channel mixer"],
    ["alphabetical", "Channels in 1 2 3 4 order"],
    ["values", "Always show names and values"],
    ["gain", "Trim control"],
    ["eq", "Three-band EQ"],
    ["color", "Color FX and channel knobs"],
    ["beatFx", "Beat FX controls"],
    ["knobs", "Rotary EQ"],
    ["vu", "Channel meters"],
    ["phones", "Headphone controls"],
    ["cross", "Crossfader"],
    ["swap", "Bass swap button"],
  ],
  Library: [
    ["library", "Track browser"],
    ["filters", "Key and BPM filters"],
    ["dense", "Compact rows"],
  ],
  Review: [
    ["measurements", "Measured sound"],
    ["moves", "Control history"],
  ],
};
const toggleLabels = new Map<string, string>(panes.flatMap((p) => choices[p]));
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
  close,
  tab,
  go,
}: {
  allSettings: () => void;
  view: View;
  layout: Layout;
  patch: Update;
  selectView: (mode: View) => void;
  close: () => void;
  tab: Pane;
  go: (p: Pane) => void;
}) {
  const preset = useContext(DisplayPreset);
  const [left, dock] = useState(false);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);
  const letters = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
  const accent = (side: (typeof letters)[number]) => {
    const key = `color${side}` as const;
    return (
      <div key={side} className="swatches">
        <span>Deck {letters.indexOf(side) + 1}</span>
        {(Object.keys(hues) as Hue[]).map((c) => (
          <button
            key={c}
            aria-label={"Deck " + (letters.indexOf(side) + 1) + " " + c}
            aria-pressed={layout[key] === c}
            onClick={() => patch({ [key]: c })}
            style={{ background: hues[c] }}
          >
            {layout[key] === c && <Icon name="check" size={14} />}
          </button>
        ))}
      </div>
    );
  };
  return (
    <aside
      className={"preferences " + (left ? "left" : "")}
      aria-label="Customize layout"
    >
      <div className="line prefsHead">
        <button data-id="all-settings" onClick={allSettings}>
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
        {tab === "Decks" && (
          <>
            <div className="deckCounts" role="group" aria-label="Visible decks">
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
            {letters.slice(0, layout.deckCount).map(accent)}
          </>
        )}
        {tab === "Mixer" && (
          <>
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
          </>
        )}
        {tab === "Waves" && (
          <>
            <label>
              Stack height
              <input
                aria-label="Waveform height"
                type="range"
                min={84}
                max={360}
                disabled={layout.locked}
                value={layout.waveHeight}
                onChange={(e) => patch({ waveHeight: +e.target.value })}
              />
            </label>
            <label>
              Playhead {layout.playhead}%
              <input
                type="range"
                aria-label="Playhead position"
                min={10}
                max={90}
                value={layout.playhead}
                onChange={(e) => patch({ playhead: +e.target.value })}
                onDoubleClick={() => patch({ playhead: 50 })}
              />
            </label>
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
          </>
        )}
        {tab === "Library" && (
          <>
            <p>
              Right-click any column header to choose fields for that pane.
              Click the header to sort.
            </p>
          </>
        )}

        <Visibility tab={tab} layout={layout} patch={patch} />
        {tab === "Decks" && (
          <p>
            Quantize waits for the next beat after a tap on Play, Pause, a fader
            key or bass swap. Enable the button here, then turn it on at the
            deck.
          </p>
        )}
        {tab === "Mixer" && (
          <p>
            Bronze marks Trim. The three dark controls are High, Mid and Low.
            Silver is Color. Turn on values to read levels as you mix.
          </p>
        )}
        {tab === "Review" && (
          <p>Open a recording to see this layout. Review stays read-only.</p>
        )}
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
          disabled={layout.locked}
          className="bare"
          onClick={() => patch(presetDefaults(preset, view))}
        >
          <Icon name="reset" />
          Reset {viewName[view]}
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
  tab,
  layout,
  patch,
}: {
  tab: Pane;
  layout: Layout;
  patch: Update;
}) {
  return (
    <>
      {choices[tab]
        // Only the desktop app measures its sound.
        .filter(([k]) => k !== "loadMeter" || desktop())
        .map(([k, label]) => (
          <Toggle key={k} k={k} label={label} layout={layout} patch={patch} />
        ))}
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
        disabled={k === "longBars" && !layout.phrases}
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
    const listed = settings.find((x) => x.key === "view." + key);
    return {
      key: "view." + key,
      label: listed?.label ?? toggleLabels.get(key),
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
  ];
}
/** Checks every value first; throws naming the first that does not fit. */
export function checkPrefs(values: Record<string, unknown>) {
  const out: { layout: Partial<Layout>; mode?: View; preset?: Preset } = {
    layout: {},
  };
  for (const [name, v] of Object.entries(values)) {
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
const sizes = ["height", "mixerWidth", "waveHeight"] as const;
/** What the Layout panel enforces by disabling its controls. */
export function checkRules(change: Partial<Layout>, page: Layout) {
  const after = { ...page, ...change };
  if (after.locked && sizes.some((k) => k in change && change[k] !== page[k]))
    throw Error("Sizes are locked. Send view.locked false first");
  if (change.longBars !== undefined && !after.phrases)
    throw Error("view.longBars needs view.phrases on");
}
