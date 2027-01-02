import { Empty } from "./empty";
import { usePlacement } from "./track-placement";
import { downloadable } from "./beatport-data";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as Key,
  type MouseEvent as Click,
} from "react";
import {
  filterTracks,
  letter,
  type Library,
  type Song,
  type Side,
} from "./api";
import { displayKey, tempo } from "./music";
import { TrackName } from "./track-name";
import { creditOf } from "./display-credits";
import { providerReference } from "./deck-drop";
import { supplied } from "./elsewhere";
import { offline } from "./computers";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import {
  filters,
  listIndex,
  rankLists,
  rankActions,
  settingDestinations,
  results,
  stepFilter,
  type Filter,
  type Hit,
} from "./quick-search";
import { findable, place, type Found } from "./settings";
import type { Section } from "./settings-registry";
import { menuActions, type MenuItems } from "./menu-actions";
import { useSharedCrates } from "./sharing";
import { ariaKeys, keys, mac } from "./shortcuts";
import { MissingTracks, useMissing, withoutMissing } from "./missing-tracks";
import { useHidden } from "./use-hidden";
import { useComputerLists } from "./computers";
import { QuickControl, type QuickPreferences } from "./quick-control";
import "./quick-find.css";

function adjustableSetting(hit: Hit) {
  if (hit.kind === "setting" && !("tab" in hit.setting)) return hit.setting;
}

function resultShortcut(hit: Hit) {
  if (hit.kind === "action") return hit.action.shortcut;
  if (hit.kind === "setting" && hit.setting.key === "settings")
    return keys.settings;
}

const groups = [
  ["track", "Tracks"],
  ["list", "Playlists"],
  ["action", "Actions"],
  ["setting", "Settings"],
] as const;
const empty: Record<Filter, string> = {
  all: "No matches",
  tracks: "No matching tracks",
  playlists: "No matching playlists",
  actions: "No matching actions",
  settings: "No matching settings",
};

/** A double-click may close the search on its first click. Its second must
 * not reach the deck or mixer control underneath. */
function guardRepeat({ detail, clientX, clientY, currentTarget }: Click) {
  if (!detail) return; // A key or an agent.
  const stop = (e: MouseEvent) => {
    if (currentTarget.isConnected) return;
    // Ctrl+K can reopen search before the double-click interval ends.
    if (e.target instanceof Element && e.target.closest(".quickFind")) return;
    if (Math.hypot(e.clientX - clientX, e.clientY - clientY) > 8) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const events = [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "dblclick",
  ] as const;
  for (const name of events) window.addEventListener(name, stop, true);
  // Longer than the slowest double-click Windows allows, 900 ms.
  setTimeout(() => {
    for (const name of events) window.removeEventListener(name, stop, true);
  }, 1000);
}

function useQuickResults(
  lib: Library,
  keepInTray: boolean,
  q: string,
  filter: Filter,
  items: MenuItems,
) {
  const crates = useSharedCrates();
  const computers = useComputerLists();
  const lists = useMemo(
    () => listIndex(lib, [...crates, ...computers]),
    [lib, crates, computers],
  );
  const options = useMemo(() => findable(keepInTray), [keepInTray]);
  // Matched on typing only. Changing the filter reuses these.
  const { songs } = lib;
  const hidden = useHidden(lib);
  const missingShown = useMissing();
  const all = useMemo(
    () => withoutMissing(hidden.visible(songs), missingShown),
    [songs, missingShown, hidden],
  );
  const tracks = useMemo(() => filterTracks(all.rows, q, "", "", ""), [all, q]);
  const missing = useMemo(
    () => filterTracks(all.missing, q, "", "", "").length,
    [all, q],
  );
  const more = filter === "all" || filter === "tracks" ? missing : 0;
  const foundLists = useMemo(() => rankLists(lists, q), [lists, q]);
  const foundSettings = useMemo(
    () => settingDestinations(options, q),
    [options, q],
  );
  const actions = useMemo(() => rankActions(menuActions(items), q), [items, q]);
  const rows = useMemo(
    () => results(filter, q, tracks, foundLists, foundSettings, actions),
    [filter, q, tracks, foundLists, foundSettings, actions],
  );
  const count: Partial<Record<Filter, number>> = q.trim()
    ? {
        tracks: tracks.length,
        playlists: foundLists.length,
        actions: actions.length,
        settings: foundSettings.length,
      }
    : {};
  // Everything found in the groups shown, also past the rows drawn.
  const found = [
    ["track", tracks.length],
    ["list", foundLists.length],
    ["action", actions.length],
    ["setting", foundSettings.length],
  ] as const;
  const total = found.reduce(
    (sum, [kind, n]) => (rows.some((r) => r.kind === kind) ? sum + n : sum),
    0,
  );
  return { rows, more, count, total };
}

function actionLabel(current: Hit | undefined, filter: Filter, song?: Song) {
  if (current ? !song : filter !== "all" && filter !== "tracks") return "Open";
  if (song?.unavailable && providerReference(song.id)) return "Link audio";
  if (song?.unavailable && song.beatport && !downloadable(song))
    return "Find on Beatport";
  return "Load";
}

function resultId(hit: Hit) {
  if (hit.kind === "track") return "quick-track";
  if (hit.kind === "list") return "quick-list-" + hit.list.key;
  if (hit.kind === "action") return "quick-action-" + hit.action.id;
  if (hit.kind === "setting") {
    if ("tab" in hit.setting && hit.setting.tab !== "general")
      return "quick-tab-" + hit.setting.tab;
    return "quick-setting-" + hit.setting.key;
  }
}

function resultLabel(hit: Hit) {
  if (hit.kind === "track")
    return (
      <span>
        <b>
          <TrackName song={hit.song} />
        </b>
        <small>{creditOf(hit.song).artist}</small>
      </span>
    );
  if (hit.kind === "list")
    return (
      <span>
        <b>{hit.list.name}</b>
        <small>{hit.list.place}</small>
      </span>
    );
  if (hit.kind === "action")
    return (
      <span>
        <b>{hit.action.label}</b>
        <small>{hit.action.menu}</small>
      </span>
    );
  if ("tab" in hit.setting)
    return (
      <span>
        <b>{hit.setting.label}</b>
        <small>Settings</small>
      </span>
    );
  return (
    <span>
      <b>{hit.setting.label + (hit.setting.open ? "…" : "")}</b>
      <small>{place(hit.setting)}</small>
    </span>
  );
}

// With Ctrl, Shift, Cmd or Option these move the text cursor.
// Alt stays blocked elsewhere: Alt+Left leaves a browser page.
function changesFilter(e: Key) {
  return (
    (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.metaKey &&
    !(mac && e.altKey)
  );
}

export function QuickFind({
  prefs,
  items,
  openTab,
  lib,
  keepInTray,
  shown,
  close,
  load,
  available,
  camelot,
  openPlaylist,
  openSetting,
}: {
  prefs: QuickPreferences;
  items: MenuItems;
  openTab: (tab: Section) => void;
  lib: Library;
  keepInTray: boolean;
  shown: Side[];
  close: () => void;
  load: (song: Song, side?: Side) => boolean | undefined;
  available: (side: Side) => boolean | undefined;
  camelot: boolean;
  openPlaylist: (key: string) => void;
  openSetting: (setting: Found) => void;
}) {
  const place = usePlacement();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const [q, search] = useState("");
  const [filter, show] = useState<Filter>("all");
  // The row last chosen. The first one stands in while it is not listed.
  const [selected, select] = useState("");
  const [hint, note] = useState("");
  const { rows, more, count, total } = useQuickResults(
    lib,
    keepInTray,
    q,
    filter,
    items,
  );
  const index = Math.max(
    0,
    rows.findIndex((r) => r.id === selected),
  );
  const current: Hit | undefined = rows[index];
  const song = current?.kind === "track" ? current.song : undefined;
  const headed = rows[0]?.kind !== rows.at(-1)?.kind;
  function activate(hit: Hit) {
    if (hit.kind === "track") choose(hit.song);
    else if (hit.kind === "list") openPlaylist(hit.list.key);
    else if (hit.kind === "action") {
      close();
      hit.action.run();
    } else if ("tab" in hit.setting) openTab(hit.setting.tab);
    else openSetting(hit.setting);
  }
  function choose(row: Song, side?: Side) {
    const t = supplied(row);
    if (t.unavailable && providerReference(t.id)) {
      close();
      load(t, side);
      return;
    }
    const issue = t.unavailable || offline(t.id);
    if (issue && !t.beatport) {
      note(issue);
      return;
    }
    if (load(t, side)) close();
    else if (!t.unavailable) note("Choose a deck");
  }
  function reveal(i: number) {
    // The top also shows the first heading.
    if (!i) document.getElementById("quick-results")?.scrollTo(0, 0);
    else
      document
        .getElementById("quick-hit-" + i)
        ?.scrollIntoView({ block: "nearest" });
  }
  function move(n: number) {
    const i = Math.min(rows.length - 1, Math.max(0, n));
    if (i < 0) return;
    select(rows[i].id);
    note("");
    reveal(i);
  }
  function change(to: Filter) {
    show(to);
    note("");
  }
  const at = useRef(index);
  useLayoutEffect(() => {
    at.current = index;
  });
  useLayoutEffect(() => reveal(at.current), [filter]);
  function deckShortcut(e: Key) {
    if (e.altKey && /^[1-8]$/.test(e.key)) {
      e.preventDefault();
      const side = shown.find((i) => letter(i) === e.key);
      if (song && side !== undefined && available(side) && !e.repeat)
        choose(song, side);
    }
  }
  function row(hit: Hit, i: number) {
    const t = hit.kind === "track" ? hit.song : undefined;
    const shortcut = resultShortcut(hit);
    const setting = adjustableSetting(hit);
    const help =
      setting?.key === "load.practicePlay" && !prefs.decks.smart_load;
    return (
      <div
        key={hit.id}
        role="row"
        aria-selected={i === index}
        id={"quick-hit-" + i}
      >
        <div role="gridcell">
          <button
            type="button"
            tabIndex={-1}
            data-id={resultId(hit)}
            className="bare"
            aria-keyshortcuts={ariaKeys(shortcut)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!t) return activate(hit);
              if (place) {
                place(supplied(t));
                close();
                return;
              }
              select(hit.id);
              note("");
            }}
            onDoubleClick={() => !place && t && choose(t)}
          >
            {resultLabel(hit)}
            {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
            {t?.unavailable && (
              <small>
                {providerReference(t.id) ??
                  (t.beatport ? "Beatport" : "Missing file")}
              </small>
            )}
            {t && <small>{displayKey(t.key, camelot)}</small>}
            {t && <small>{t.tagged ? tempo(t.marks.bpm) : ""}</small>}
          </button>
        </div>
        {setting && (
          <div role="gridcell" className="quickControl">
            {help && <small>Needs Smart deck loading</small>}
            <QuickControl
              setting={setting}
              prefs={prefs}
              active={i === index}
              select={() => {
                select(hit.id);
                note("");
              }}
            />
          </div>
        )}
      </div>
    );
  }
  return (
    <Pop title="Search" close={close} scrollBody>
      <section
        className="quickFind"
        onClick={(e) => {
          if (!(
            e.target instanceof Element && e.target.closest(".quickControl")
          ))
            guardRepeat(e);
        }}
      >
        <label>
          <Icon name="search" />
          <input
            ref={field}
            type="search"
            data-id="quick-find"
            aria-label="Search tracks, playlists, actions and settings"
            placeholder="Search tracks, playlists, actions and settings"
            value={q}
            role="combobox"
            aria-expanded="true"
            aria-haspopup="grid"
            aria-controls="quick-results"
            aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter"
            aria-activedescendant={current ? "quick-hit-" + index : undefined}
            onChange={(e) => {
              search(e.target.value);
              reveal(0);
              select("");
              note("");
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                move(index + (e.key === "ArrowDown" ? 1 : -1));
              }
              if (changesFilter(e)) {
                e.preventDefault();
                change(stepFilter(filter, e.key === "ArrowRight" ? 1 : -1));
              }
              if (e.key === "Enter") {
                e.preventDefault();
                if (current && !e.repeat) activate(current);
              }
              deckShortcut(e);
            }}
          />
        </label>
        <div role="group" aria-label="Filter results" className="quickFilters">
          {filters.map(([key, name]) => (
            <button
              key={key}
              type="button"
              tabIndex={-1}
              data-id={"quick-filter-" + key}
              aria-pressed={filter === key}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => change(key)}
            >
              {name}
              {count[key] !== undefined && (
                <small>{count[key] > 99 ? "99+" : count[key]}</small>
              )}
            </button>
          ))}
          <span aria-hidden="true">← →</span>
        </div>
        <div role="grid" id="quick-results" aria-label="Results">
          {groups.map(([kind, title]) => {
            const group = rows.flatMap((r, i) =>
              r.kind === kind ? [row(r, i)] : [],
            );
            if (!group.length || !headed) return group;
            return (
              <div key={kind} role="rowgroup" aria-labelledby={"quick-" + kind}>
                <div role="row">
                  <h3 role="columnheader" id={"quick-" + kind}>
                    {title}
                  </h3>
                </div>
                {group}
              </div>
            );
          })}
          {!rows.length && !more && (
            <div role="row">
              <div role="gridcell">
                <Empty icon="search" name={empty[filter]} />
              </div>
            </div>
          )}
          {more > 0 && (
            <div role="row" onMouseDown={(e) => e.preventDefault()}>
              <div role="gridcell">
                <MissingTracks id="search" count={more} />
              </div>
            </div>
          )}
        </div>
        <p role="status" className={hint ? undefined : "sr"}>
          {hint ||
            `${filters.find(([key]) => key === filter)![1]}, ${total.toLocaleString()} ${
              total === 1 ? "result" : "results"
            }`}
        </p>
        <div className="quickActions" role="group" aria-label="Search actions">
          <button
            className="primary"
            disabled={!current}
            onClick={() => current && activate(current)}
          >
            {actionLabel(current, filter, song)} <kbd>Enter</kbd>
          </button>
          {song && <span>Deck</span>}
          {song &&
            shown.map((i) => (
              <button
                key={i}
                disabled={!available(i)}
                aria-label={"Load on deck " + letter(i)}
                data-hint={
                  "Load on deck " + letter(i) + " · Alt + " + letter(i)
                }
                onClick={() => choose(song, i)}
              >
                {letter(i)}
              </button>
            ))}
        </div>
      </section>
    </Pop>
  );
}
