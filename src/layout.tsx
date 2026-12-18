import { waveScales } from "./visible-audio";
import { useEffect, useState, type CSSProperties } from "react";
import { Icon, type Glyph } from "./icons";
import { complain } from "./api";

export const views = ["stack", "mix", "browse"] as const;
export type View = (typeof views)[number];
export const viewName = { mix: "Split", stack: "Stacked", browse: "Browse" };
export const columnName = {
  artist: "Artist",
  key: "Key",
  bpm: "BPM",
  plays: "DJ plays",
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
};
type Hue = keyof typeof hues;
const defaults = {
  height: 430,
  locked: false,
  mixerWidth: 390,
  zoom: 8,
  waveHeight: 194,
  camelot: true,
  values: false,
  knobLabels: "shared",
  pads: true,
  parts: true,
  detail: true,
  overview: true,
  frequency: true,
  fitQuiet: true,
  ruler: true,
  longBars: true,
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
function read(): Book {
  const book: Book = { mode: "stack", pages: { ...initial } };
  try {
    const saved = JSON.parse(localStorage.getItem(locationKey) || "null");
    if (!saved || !views.includes(saved.mode)) return book;
    book.mode = saved.mode;
    for (const m of views) {
      const savedPage = saved.pages?.[m];
      if (!savedPage) continue;
      const checked = { ...initial[m] };
      for (const k of Object.keys(checked) as Array<keyof Layout>) {
        const v = savedPage[k];
        if (typeof v !== typeof checked[k]) continue;
        if (
          (k === "colorA" ||
            k === "colorB" ||
            k === "colorC" ||
            k === "colorD") &&
          !Object.hasOwn(hues, v)
        )
          continue;
        if (k === "knobLabels" && !["shared", "quiet", "full"].includes(v))
          continue;
        if (k === "markPosition" && !["time", "pads"].includes(v)) continue;
        if (k === "times" && !["both", "elapsed", "remaining"].includes(v))
          continue;
        if (k === "height" && !(v >= 266 && v <= 750)) continue;
        if (k === "mixerWidth" && !(v >= 325 && v <= 520)) continue;
        if (k === "waveHeight" && !(v >= 84 && v <= 360)) continue;
        if (k === "zoom" && !waveScales.includes(v)) continue;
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
      book.pages[m] = checked;
    }
  } catch {
    /* Use a working layout if the settings file is unreadable. */
  }
  return book;
}
export type Update = (patch: Partial<Layout>) => void;
function roomToGrow() {
  return Math.max(1, Math.min(1.85, innerWidth / 1660, innerHeight / 1020));
}
export function useLayout() {
  const [space, grow] = useState(() => ({
    stretch: roomToGrow(),
    height: innerHeight,
  }));
  useEffect(() => {
    const resize = () => grow({ stretch: roomToGrow(), height: innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const [book, write] = useState(read);
  useEffect(() => {
    try {
      localStorage.setItem(locationKey, JSON.stringify(book));
    } catch {
      complain("Window preferences could not be saved");
    }
  }, [book]);
  const view = book.mode,
    layout = book.pages[view];
  const patch: Update = (values) =>
    write((b) => ({
      ...b,
      pages: Object.fromEntries(
        views.map((key) => [
          key,
          {
            ...b.pages[key],
            ...(key === b.mode ? values : {}),
            ...(values.locked === undefined ? {} : { locked: values.locked }),
            ...(values.camelot === undefined
              ? {}
              : { camelot: values.camelot }),
          },
        ]),
      ) as Book["pages"],
    }));
  const selectView = (mode: View) => write((b) => ({ ...b, mode }));
  const { stretch } = space;
  const stacked = view === "stack" && layout.detail;
  const vertical = stacked
    ? Math.min(stretch, Math.max(0.76, space.height / 840))
    : stretch;
  // With the range and zero lock above each fader, two stacked decks
  // need about 310 px to keep a 90 px throw at 720 logical pixels.
  // Scale their controls separately so the lanes and divider stay in sync.
  const deckScale =
    stacked && layout.pitch
      ? Math.max(vertical, Math.min(0.94, space.height / 760))
      : vertical;
  const style = {
    "--a": hues[layout.colorA],
    "--b": hues[layout.colorB],
    "--c": hues[layout.colorC],
    "--d": hues[layout.colorD],
    "--space-scale": stretch,
    "--waves-h": Math.round(layout.waveHeight * vertical) + "px",
    "--mixer-w": Math.round(layout.mixerWidth * stretch) + "px",
    "--desk-h": Math.round(layout.height * deckScale) + "px",
  } as CSSProperties;
  return { view, layout, patch, style, vertical, selectView };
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
          title={viewName[m] + " layout"}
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
type ToggleKey = {
  [K in keyof Layout]: Layout[K] extends boolean ? K : never;
}[keyof Layout];
const choices: Record<Pane, Array<[ToggleKey, string]>> = {
  Decks: [
    ["pitch", "Tempo fader"],
    ["sync", "Show Sync and Master"],
    ["keyLock", "Key lock"],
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
    ["mirror", "Swap left and right decks"],
    ["flipRows", "Swap top and bottom decks"],
  ],
  Waves: [
    ["overview", "Whole track"],
    ["detail", "Moving waveform"],
    ["ruler", "Beatgrid"],
    ["longBars", "Highlight 64-beat phrases"],
    ["markers", "Cue, memory and drop markers"],
    ["autoCues", "Auto cue diamonds"],
    ["fitQuiet", "Enlarge quieter waveforms"],
    ["frequency", "3 bands · blue lows, orange mids, white highs"],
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
const tabs: Record<Pane, Glyph> = {
  Decks: "mix",
  Waves: "waves",
  Mixer: "settings",
  Library: "library",
  Review: "takes",
};
import { DeckDefaults } from "./deck-settings";
import type { DeckSettings } from "./api";
export function LayoutPanel({
  deckSettings,
  view,
  layout,
  patch,
  selectView,
  close,
  tab,
  go,
  preload,
  onPreload,
}: {
  deckSettings: DeckSettings;
  preload: boolean;
  onPreload: (value: boolean) => void;
  view: View;
  layout: Layout;
  patch: Update;
  selectView: (mode: View) => void;
  close: () => void;
  tab: Pane;
  go: (p: Pane) => void;
}) {
  const [left, dock] = useState(false);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);
  const accent = (side: "A" | "B" | "C" | "D") => {
    const key = ("color" + side) as "colorA" | "colorB" | "colorC" | "colorD";
    return (
      <div className="swatches">
        <span>Deck {"ABCD".indexOf(side) + 1}</span>
        {(Object.keys(hues) as Hue[]).map((c) => (
          <button
            key={c}
            title={c}
            aria-label={"Deck " + ("ABCD".indexOf(side) + 1) + " " + c}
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
        <strong>Customize</strong>
        <span className="grow" />
        <button
          className="bare"
          onClick={() => dock(!left)}
          title="Move panel to the other side"
          aria-label="Move panel"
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
            {accent("A")}
            {accent("B")}
            {accent("C")}
            {accent("D")}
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
          </>
        )}
        {tab === "Library" && (
          <>
            <label>
              Key notation
              <select
                aria-label="Key notation"
                value={layout.camelot ? "wheel" : "musical"}
                onChange={(e) => patch({ camelot: e.target.value === "wheel" })}
              >
                <option value="wheel">Camelot · 7A</option>
                <option value="musical">Musical · Dm</option>
              </select>
            </label>
            <p>
              Right-click any column header to choose fields for that pane.
              Click the header to sort.
            </p>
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
              In solo mode, prepare tracks you select or hover over and nearby
              tracks in the current sort order.
            </p>
            <label>
              Preload tracks for B2B
              <input
                data-id="auto-preview"
                type="checkbox"
                checked={preload}
                onChange={(e) => onPreload(e.target.checked)}
              />
            </label>
            <p>
              In a room, hovering a track shares a short audio preview. The next
              track in your playlist can load ahead too. Private tracks stay
              locked.
            </p>
          </>
        )}
        {tab === "Decks" && <DeckDefaults settings={deckSettings} />}
        {choices[tab].map(([k, label]) => (
          <label key={k}>
            {label}
            <input
              type="checkbox"
              data-id={"pref-" + k}
              checked={layout[k]}
              onChange={() => patch({ [k]: !layout[k] })}
            />
          </label>
        ))}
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
          onClick={() => patch(initial[view])}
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
