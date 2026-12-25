import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
import { providerReference } from "./deck-drop";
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
import "./quick-find.css";

const groups = [
  ["track", "Tracks"],
  ["list", "Playlists"],
  ["setting", "Settings"],
] as const;
const empty: Record<Filter, string> = {
  all: "No matches",
  tracks: "No matching tracks",
  playlists: "No matching playlists",
  settings: "No matching settings",
};

const mac = navigator.platform.startsWith("Mac");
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
  const crates = useSharedCrates();
  const lists = useMemo(() => listIndex(lib, crates), [lib, crates]);
  const options = useMemo(() => findable(keepInTray), [keepInTray]);
  // Matched on typing only. Changing the filter reuses these.
  const { songs } = lib;
  const tracks = useMemo(() => filterTracks(songs, q, "", "", ""), [songs, q]);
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
  const index = Math.max(
    0,
    rows.findIndex((r) => r.id === selected),
  );
  const current: Hit | undefined = rows[index];
  const song = current?.kind === "track" ? current.song : undefined;
  const opens = current
    ? !song
    : filter === "playlists" || filter === "settings";
  const headed = rows[0]?.kind !== rows.at(-1)?.kind;
  function activate(hit: Hit) {
    if (hit.kind === "track") choose(hit.song);
    else if (hit.kind === "list") openPlaylist(hit.list.key);
    else openSetting(hit.setting);
  }
  function choose(t: Song, side?: Side) {
    if (t.unavailable && providerReference(t.id)) {
      close();
      load(t, side);
      return;
    }
    if (t.unavailable && !t.beatport) {
      note(t.unavailable);
      return;
    }
    if (load(t, side)) close();
    else if (!t.unavailable) note("Choose a deck below to replace its track.");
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
  function row(hit: Hit, i: number) {
    const t = hit.kind === "track" ? hit.song : undefined;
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
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (!t) return activate(hit);
          select(hit.id);
          note("");
        }}
        onDoubleClick={() => t && choose(t)}
      >
        {hit.kind === "track" ? (
          <span>
            <b>{hit.song.title}</b>
            <small>{hit.song.artist}</small>
          </span>
        ) : hit.kind === "list" ? (
          <span>
            <b>{hit.list.name}</b>
            <small>{hit.list.place}</small>
          </span>
        ) : (
          <span>
            <b>{hit.setting.label + (hit.setting.open ? "…" : "")}</b>
            <small>{place(hit.setting)}</small>
          </span>
        )}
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
              // With Ctrl, Shift, Cmd or Option these move the text cursor.
              // Alt stays blocked elsewhere: Alt+Left leaves a browser page.
              if (
                (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
                !e.ctrlKey &&
                !e.shiftKey &&
                !e.metaKey &&
                !(mac && e.altKey)
              ) {
                e.preventDefault();
                change(stepFilter(filter, e.key === "ArrowRight" ? 1 : -1));
              }
              if (e.key === "Enter") {
                e.preventDefault();
                if (current && !e.repeat) activate(current);
              }
              if (e.altKey && /^[1-8]$/.test(e.key)) {
                e.preventDefault();
                const side = shown.find((i) => letter(i) === e.key);
                if (song && side !== undefined && available(side) && !e.repeat)
                  choose(song, side);
              }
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
          {!rows.length && <p>{empty[filter]}</p>}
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
            {opens
              ? "Open"
              : song?.unavailable && providerReference(song.id)
                ? "Link audio"
                : song?.unavailable && song.beatport
                  ? "Find on Beatport"
                  : "Load"}{" "}
            <kbd>Enter</kbd>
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
