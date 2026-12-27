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
import { shownTitle } from "./track-columns";
import { providerReference } from "./deck-drop";
import { supplied } from "./elsewhere";
import { offline } from "./computers";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import {
  filters,
  listIndex,
  rankLists,
  rankSettings,
  results,
  stepFilter,
  type Filter,
  type Hit,
} from "./quick-search";
import { findable, place, type Found } from "./settings";
import { useSharedCrates } from "./sharing";
import { ariaKeys, keys, mac } from "./shortcuts";
import { MissingTracks, useMissing, withoutMissing } from "./missing-tracks";
import { useComputerLists } from "./computers";
import "./quick-find.css";

const groups = [
  ["track", "Tracks"],
  ["list", "Playlists"],
  ["setting", "Settings"],
] as const;
const allSettings: Found = {
  key: "settings",
  label: "Settings",
  section: "general",
};
const empty: Record<Filter, string> = {
  all: "No matches",
  tracks: "No matching tracks",
  playlists: "No matching playlists",
  settings: "No matching settings",
};

/** A double-click may close the search on its first click. Its second must
 * not reach the deck or mixer control underneath. */
function guardRepeat({ detail, clientX, clientY, currentTarget }: Click) {
  if (!detail) return; // A key or an agent.
  const stop = (e: MouseEvent) => {
    if (currentTarget.isConnected) return;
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
) {
  const crates = useSharedCrates();
  const computers = useComputerLists();
  const lists = useMemo(
    () => listIndex(lib, [...crates, ...computers]),
    [lib, crates, computers],
  );
  const options = useMemo(
    () => [allSettings, ...findable(keepInTray)],
    [keepInTray],
  );
  // Matched on typing only. Changing the filter reuses these.
  const { songs } = lib;
  const missingShown = useMissing();
  const all = useMemo(
    () => withoutMissing(songs, missingShown),
    [songs, missingShown],
  );
  const tracks = useMemo(() => filterTracks(all.rows, q, "", "", ""), [all, q]);
  const missing = useMemo(
    () => filterTracks(all.missing, q, "", "", "").length,
    [all, q],
  );
  const more = filter === "all" || filter === "tracks" ? missing : 0;
  const foundLists = useMemo(() => rankLists(lists, q), [lists, q]);
  const foundSettings = useMemo(() => rankSettings(options, q), [options, q]);
  const rows = useMemo(
    () => results(filter, q, tracks, foundLists, foundSettings),
    [filter, q, tracks, foundLists, foundSettings],
  );
  const count: Partial<Record<Filter, number>> = q.trim()
    ? {
        tracks: tracks.length,
        playlists: foundLists.length,
        settings: foundSettings.length,
      }
    : {};
  // Everything found in the groups shown, also past the rows drawn.
  const found = [
    ["track", tracks.length],
    ["list", foundLists.length],
    ["setting", foundSettings.length],
  ] as const;
  const total = found.reduce(
    (sum, [kind, n]) => (rows.some((r) => r.kind === kind) ? sum + n : sum),
    0,
  );
  return { rows, more, count, total };
}

function actionLabel(current: Hit | undefined, filter: Filter, song?: Song) {
  if (current ? !song : filter === "playlists" || filter === "settings")
    return "Open";
  if (song?.unavailable && providerReference(song.id)) return "Link audio";
  if (song?.unavailable && song.beatport) return "Find on Beatport";
  return "Load";
}

function resultLabel(hit: Hit) {
  if (hit.kind === "track")
    return (
      <span>
        <b>{shownTitle(hit.song)}</b>
        <small>{hit.song.artist}</small>
      </span>
    );
  if (hit.kind === "list")
    return (
      <span>
        <b>{hit.list.name}</b>
        <small>{hit.list.place}</small>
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
    const shortcut =
      hit.kind === "setting" && hit.setting === allSettings
        ? keys.settings
        : undefined;
    return (
      <button
        key={hit.id}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={i === index}
        id={"quick-hit-" + i}
        data-id={
          hit.kind === "list"
            ? "quick-list-" + hit.list.key
            : hit.kind === "setting"
              ? "quick-setting-" + hit.setting.key
              : undefined
        }
        className="bare"
        aria-keyshortcuts={ariaKeys(shortcut)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (!t) return activate(hit);
          select(hit.id);
          note("");
        }}
        onDoubleClick={() => t && choose(t)}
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
    );
  }
  return (
    <Pop title="Search" close={close} dismissOutside>
      <section className="quickFind" onClick={guardRepeat}>
        <label>
          <Icon name="search" />
          <input
            ref={field}
            type="search"
            data-id="quick-find"
            aria-label="Search tracks, playlists and settings"
            placeholder="Search tracks, playlists and settings"
            value={q}
            role="combobox"
            aria-expanded="true"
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
        <div role="listbox" id="quick-results" aria-label="Results">
          {groups.map(([kind, title]) => {
            const group = rows.flatMap((r, i) =>
              r.kind === kind ? [row(r, i)] : [],
            );
            if (!group.length || !headed) return group;
            return (
              <div key={kind} role="group" aria-labelledby={"quick-" + kind}>
                <h3 id={"quick-" + kind}>{title}</h3>
                {group}
              </div>
            );
          })}
          {!rows.length && !more && <p>{empty[filter]}</p>}
          <div onMouseDown={(e) => e.preventDefault()}>
            <MissingTracks id="search" count={more} />
          </div>
        </div>
        <p role="status" className={hint ? undefined : "sr"}>
          {hint ||
            `${filters.find(([key]) => key === filter)![1]}, ${total.toLocaleString()} ${
              total === 1 ? "result" : "results"
            }`}
        </p>
        <footer>
          <button
            className="primary"
            disabled={!current}
            onClick={() => current && activate(current)}
          >
            {actionLabel(current, filter, song)} <kbd>Enter</kbd>
          </button>
          <span>Deck</span>
          {shown.map((i) => (
            <button
              key={i}
              disabled={!song || !available(i)}
              aria-label={"Load on deck " + letter(i)}
              data-hint={"Load on deck " + letter(i) + " · Alt + " + letter(i)}
              onClick={() => song && choose(song, i)}
            >
              {letter(i)}
            </button>
          ))}
        </footer>
      </section>
    </Pop>
  );
}
