import { Empty } from "./empty";
import { searchChord } from "./app/shortcut";
import { useEffect, useState } from "react";
import { clock, db, type Snapshot } from "./api";
import {
  Toggle,
  type Layout,
  type Pane,
  type ToggleKey,
  type Update,
} from "./layout";
import { pointOut, Pop } from "./widgets";
import { Icon } from "./icons";
import type { useRecordingFormat } from "./recordings";
import {
  search,
  sections,
  settings,
  rows,
  type Panel,
  type Section,
  type Setting,
} from "./settings-registry";
import { seen } from "./settings-store";
import "./settings.css";
import { ResetPage, shown } from "./settings-rows";
import { SettingsPage } from "./settings-pages";

export type SettingsSection = Section;
type Show = (panel: Exclude<Panel, "layout"> | "updates") => void;
export type SettingsProps = {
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

export type Found = Setting & { field?: ToggleKey; pane?: Pane };
const extra = rows.filter((x) => "pane" in x) as Found[];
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
  x.key.startsWith("gesture.") ||
  [
    "view.waveColor",
    "view.vocalColor",
    "view.barColor",
    "view.needleColor",
    "view.overviewHeight",
    "view.waveHeight",
    "view.playhead",
    "view.trackOffset",
  ].includes(x.key)
    ? "Waves"
    : "Decks";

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
  if (!found.length) return <Empty icon="search" name="No matches" />;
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

function DeskStatus({ s }: Pick<SettingsProps, "s">) {
  const { board, levels } = s.view;
  const playing = board.decks
    .flatMap((d, i) => (d.playing ? [i + 1] : []))
    .join(", ");
  return (
    <div className="settingsStatus">
      <span>{playing ? "Playing · " + playing : "Decks stopped"}</span>
      <span>Master {db(levels.master)}</span>
      {s.agent_enabled && <span>Agent access on</span>}
      {s.record && <strong>● REC {clock(s.record[0])}</strong>}
    </div>
  );
}

function Navigation({
  section,
  select,
  query,
  find,
}: Pick<SettingsProps, "section" | "select"> & {
  query: string;
  find: (query: string) => void;
}) {
  return (
    <nav aria-label="Settings sections">
      <h2>Settings</h2>
      <input
        // The dialog opens after React mounts it and focuses this field.
        ref={(node) => {
          if (node) node.autofocus = true;
        }}
        type="search"
        className="settingsFind"
        data-id="settings-search"
        aria-label="Search settings"
        placeholder="Search settings"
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
  );
}

export function Settings(props: SettingsProps) {
  const {
    s,
    section,
    at,
    select,
    close,
    show,
    preview,
    layout,
    patch,
    notice,
  } = props;
  const [query, find] = useState("");
  const [target, aim] = useState(at);
  useEffect(() => {
    if (!query) seen(section);
  }, [query, section]);
  // Focus goes back where it was when Settings closes.
  const [back] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => back?.focus(), [back]);
  useEffect(() => {
    // Inside Settings, either search shortcut focuses its own search field.
    const key = (e: KeyboardEvent) => {
      if (
        searchChord(e, true) &&
        document.querySelectorAll("dialog[open]").length === 1
      ) {
        e.preventDefault();
        const field = document.querySelector<HTMLInputElement>(".settingsFind");
        field?.focus();
        field?.select();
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
  return (
    <Pop
      title="Settings"
      page
      close={close}
      heading={
        <>
          <button className="bare" data-id="settings-back" onClick={close}>
            ‹ Back to mix
          </button>
          <DeskStatus s={s} />
        </>
      }
    >
      <div className="settingsPage windowPage">
        <Navigation
          section={section}
          select={select}
          query={query}
          find={find}
        />
        <section
          key={query ? "search" : section}
          className="settingsBody"
          aria-labelledby="sectionTitle"
        >
          <div className="settingsHeading">
            <h2 id="sectionTitle">
              {query
                ? "Search"
                : sections.find(([key]) => section === key)?.[1]}
            </h2>
            {!query && <ResetPage section={section} />}
          </div>
          {query ? (
            <Results
              query={query}
              keepInTray={s.deck_settings.keep_in_tray}
              layout={layout}
              patch={patch}
              go={go}
            />
          ) : (
            <SettingsPage {...props} />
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
