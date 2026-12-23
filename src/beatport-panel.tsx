import { recoveryDeck } from "./deck-drop";
import { on } from "./flags";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clock, HZ, songMap, type Library, type Song, type Side } from "./api";
import { displayKey, keyHint, tempo } from "./music";
import { Icon, type Glyph } from "./icons";
import { Pop } from "./widgets";
import {
  callBP,
  info,
  fileLabel,
  isReady,
  needsReview,
  type Quality,
  type Activity,
  type EntryPoint,
  type SourceTrack,
  type Page,
  type RemoteList,
  type Batch,
} from "./beatport";
import { Recording } from "./beatport-recording";
import { BeatportLists } from "./beatport-lists";
import { usePurchases } from "./beatport-purchases";
import { localOptions } from "./beatport-matches";
import { BeatportPreferences, Downloads, type Work } from "./beatport-account";
import { MusicFolders, useMusicPriority } from "./music-folders";
import "./beatport.css";

type Tab = "local" | "search" | "lists" | "queue" | "account";
type Filter = "All" | "Need a file" | "Possible copies" | "Review" | "On disk";
type Remote = {
  op: "tracks" | "search" | "playlists";
  page: number;
  group?: Batch;
  q?: string;
};
const nav: [Tab, Glyph, string][] = [
  ["local", "library", "Library"],
  ["search", "search", "Catalog"],
  ["lists", "playlist", "Playlists"],
  ["queue", "update", "Downloads"],
  ["account", "settings", "Settings"],
];
const perPage = 48;
type StoreLink = { kind: Batch["kind"] | "track"; id: string };
const isLink = (text: string) =>
  /^(?:https?:|www\.|beatport\.com|beatport:|\/v4\/)/i.test(text);
const isNumber = (text: string) => /^[0-9]+$/.test(text);
const parseLink = (text: string) => callBP<StoreLink>("parse", { text });
function quality(): Quality {
  const q = localStorage.getItem("bpQuality");
  return q === "high" || q === "medium" ? q : "lossless";
}
// A list read from Rekordbox's cache syncs as the account playlist with the
// same ID. The backend keeps both if the account's list is another one.
function toBatch(key: string, name: string): Batch | undefined {
  const match =
    /^bp-(playlist|curated|chart|release|rekordbox)-([1-9]\d{0,9})$/.exec(key);
  if (!match) return undefined;
  const kind = match[1] === "rekordbox" ? "playlist" : match[1];
  return { kind: kind as Batch["kind"], id: match[2], name };
}
export const Beatport = memo(function Beatport({
  initial,
  lib,
  close,
  reload,
  checking,
  onLoad,
  nextDeck,
  inRoom,
  camelot,
}: {
  initial: EntryPoint;
  lib: Library;
  close: () => void;
  reload: () => Promise<void>;
  checking: boolean;
  onLoad?: (song: Song) => void;
  nextDeck?: Side;
  inRoom: boolean;
  camelot: boolean;
}) {
  const [activity, status] = useState<Activity>(),
    [busy, working] = useState(false),
    [message, report] = useState(""),
    [error, warn] = useState("");
  const [folders, showFolders] = useState(false);
  const purchaseStatus = usePurchases(activity?.purchases, reload, report);
  const [tab, navigate] = useState<Tab>(
      initial.syncPlaylists ? "lists" : "local",
    ),
    [resumeTab, resume] = useState<Tab>("search"),
    [filter, limit] = useState<Filter>("All"),
    [q, query] = useState(""),
    [page, turn] = useState<number>(),
    [selection, select] = useState(initial.track || initial.item?.id),
    [occurrence, focusRow] = useState(-1);
  const [source, choose] = useState(initial.playlist),
    [format, qualityChange] = useState<Quality>(quality);
  const [recovery, recover] = useState<SourceTrack>();
  const [term, search] = useState(""),
    [remote, view] = useState<Remote>(),
    [catalog, display] = useState<Page<SourceTrack>>(),
    [playlists, offer] = useState<Page<RemoteList>>(),
    [confirm, ask] = useState<string>();
  const generation = useRef(0),
    serial = useRef(0),
    pending = useRef(false);
  const update = useCallback(async () => {
    const request = ++serial.current,
      next = await callBP<Activity>("status");
    if (request === serial.current) status(next);
  }, []);
  useEffect(() => {
    let alive = true,
      handle: number;
    async function poll() {
      try {
        await update();
        if (alive) handle = window.setTimeout(poll, active ? 475 : 2400);
      } catch (e) {
        if (alive) warn(String(e));
      }
    }
    const active =
      activity?.task.active ||
      activity?.scan?.active ||
      activity?.sync.running ||
      busy;
    void poll();
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [
    update,
    activity?.task.active,
    activity?.scan?.active,
    activity?.sync.running,
    busy,
  ]);
  const syncRequested = useRef(!!initial.syncPlaylists);
  useEffect(() => {
    if (!syncRequested.current || !activity) return;
    syncRequested.current = false;
    if (!activity.account.signed) {
      navigate("account");
      return;
    }
    if (!activity.sync.running)
      void callBP("sync_now")
        .then(update)
        .catch((e) => warn(String(e)));
  }, [activity, update]);
  const work: Work = (fn) => {
    if (pending.current) return;
    pending.current = true;
    working(true);
    report("");
    warn("");
    void fn()
      .catch((e) => {
        if (String(e) !== "Sign-in cancelled") warn(String(e));
      })
      .finally(() => {
        working(false);
        pending.current = false;
        void update().catch((e) => warn(String(e)));
      });
  };
  const ready = async () => {
    await reload();
    await update();
  };
  function matchFolder() {
    work(async () => {
      const r = await callBP<{
        count: number;
        skipped: number;
        errors: number;
      } | null>("scan_folder");
      if (!r) return;
      showFolders(false);
      await ready();
      report(
        r.count.toLocaleString() +
          " recognized · " +
          r.skipped.toLocaleString() +
          " skipped" +
          (r.errors ? " · " + r.errors.toLocaleString() + " unreadable" : ""),
      );
    });
  }
  const activeSource = [
    ...(lib.beatport?.lists ?? []),
    ...(lib.catalog?.linked?.lists ?? []),
    ...(lib.catalog?.playlists ?? []),
  ].find((s) => s.key === source);
  const saved = activeSource && toBatch(activeSource.key, activeSource.name);
  const current = tab === "local" ? saved : remote?.group;
  const tracks = useMemo(() => {
    if (activeSource) {
      const byId = songMap(lib.songs);
      return activeSource.ids.flatMap((key) => {
        const t = byId.get(key);
        return t?.beatport ? [info(t)] : [];
      });
    }
    const mapped = (lib.beatport?.tracks ?? []).map(info);
    const compare = new Intl.Collator(undefined, {
      numeric: true,
      sensitivity: "base",
    }).compare;
    mapped.sort(
      (a, b) =>
        compare(a.title, b.title) ||
        compare(a.artist, b.artist) ||
        compare(a.id, b.id),
    );
    const extra = recovery ?? initial.item;
    if (extra && !lib.beatport?.byId.has(extra.id)) mapped.unshift(extra);
    return mapped;
  }, [lib, activeSource, initial.item, recovery]);
  const optionsFor = useMemo(
    () => localOptions(lib.songs, lib.catalog?.beatport?.pinned),
    [lib.songs, lib.catalog?.beatport?.pinned],
  );
  const possible = useMemo(() => {
    const ids = new Set<string>();
    // Search results may not have been saved in a local playlist yet.
    const visibleTracks = tab === "local" ? tracks : (catalog?.rows ?? []);
    for (const track of visibleTracks) {
      const file = lib.beatport?.byId.get(track.id);
      if (!isReady(file) && !needsReview(file) && optionsFor(track).length)
        ids.add(track.id);
    }
    return ids;
  }, [tracks, lib.beatport, optionsFor, tab, catalog]);
  const local = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const number = /^#([1-9]\d{0,9})$/.exec(needle)?.[1];
    const counts: Record<Filter, number> = {
      All: 0,
      "Need a file": 0,
      "Possible copies": 0,
      Review: 0,
      "On disk": 0,
    };
    const rows: SourceTrack[] = [];
    for (const t of tracks) {
      if (
        number
          ? t.id !== number
          : needle &&
            !(t.artist + " " + t.title + " " + t.id)
              .toLowerCase()
              .includes(needle)
      )
        continue;
      const s = lib.beatport?.byId.get(t.id);
      const kind = isReady(s)
        ? "On disk"
        : needsReview(s)
          ? "Review"
          : possible.has(t.id)
            ? "Possible copies"
            : "Need a file";
      counts.All++;
      counts[kind]++;
      if (filter === "All" || kind === filter) rows.push(t);
    }
    return { rows, counts };
  }, [lib.beatport, tracks, q, filter, possible]);
  const rows = useMemo(
    () => (tab === "local" ? local.rows : (catalog?.rows ?? [])),
    [tab, local.rows, catalog],
  );
  const chosenIndex = selection
    ? rows.findIndex((t) => t.id === selection)
    : -1;
  const activePage = page ?? Math.floor(Math.max(0, chosenIndex) / perPage);
  const start =
    tab === "local"
      ? Math.max(
          0,
          Math.min(activePage, Math.ceil(rows.length / perPage) - 1),
        ) * perPage
      : 0;
  const shown = tab === "local" ? rows.slice(start, start + perPage) : rows;
  const marked =
    selection && shown[occurrence]?.id === selection
      ? occurrence
      : Math.max(
          0,
          shown.findIndex((t) => t.id === selection),
        );
  const selected = shown[marked];
  useMusicPriority(
    rows,
    tab === "local" ? start + Math.max(0, marked) : marked,
    !folders,
    true,
  );
  const rowArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const current = rowArea.current?.querySelector<HTMLElement>(
      '[aria-pressed="true"]',
    );
    if (current) current.scrollIntoView({ block: "nearest" });
  }, [tab, start, marked, selected?.id]);
  const missing = useMemo(
    () => [
      ...new Set(
        rows
          .filter((t) => {
            const file = lib.beatport?.byId.get(t.id);
            return !isReady(file) && !needsReview(file) && !possible.has(t.id);
          })
          .map((t) => t.id),
      ),
    ],
    [rows, lib.beatport, possible],
  );
  const reset = () => {
    query("");
    limit("All");
    turn(0);
    ask(undefined);
    select(undefined);
  };
  const go = (value: Tab) => {
    showFolders(false);
    generation.current++;
    navigate(value);
    recover(undefined);
    reset();
    report("");
    warn("");
    view(undefined);
    offer(undefined);
    display(undefined);
  };
  const fetchPage = async (req: Remote) => {
    const index = ++generation.current;
    const result = await callBP<Page<SourceTrack> | Page<RemoteList>>(req.op, {
      q: req.q,
      page: req.page,
      kind: req.group?.kind,
      track: req.group?.id,
    });
    if (generation.current !== index) return;
    view(req);
    reset();
    if (req.op === "playlists") {
      offer(result as Page<RemoteList>);
      display(undefined);
      navigate("lists");
    } else {
      display(result as Page<SourceTrack>);
      offer(undefined);
      navigate(req.op === "tracks" ? "lists" : "search");
    }
  };
  const loadPage = (req: Remote) => work(() => fetchPage(req));
  const selectTab = (value: Tab) => {
    if (value === "account") resume("search");
    choose(undefined);
    go(value);
  };
  const openLists = () => loadPage({ op: "playlists", page: 1 });
  // The Library always resolves references on this computer. Looking up a
  // pasted link must not implicitly open a browser or contact the provider.
  function findReference(text: string) {
    work(async () => {
      const index = ++generation.current;
      const link = await parseLink(text);
      if (generation.current !== index) return;
      const { kind, id } = link;
      if (kind !== "track") {
        const has = (k: string) =>
          !!lib.beatport?.lists.some((list) => list.key === k);
        // A public link to one of the account's own playlists opens it.
        const key =
          kind === "curated" && has("bp-playlist-" + id)
            ? "bp-playlist-" + id
            : "bp-" + kind + "-" + id;
        if (!has(key))
          throw Error(
            "This " +
              (kind === "curated" ? "playlist" : kind) +
              " hasn’t been saved here yet. Use Catalog to open it online.",
          );
        choose(key);
        go("local");
        return;
      }
      if (!activeSource || !tracks.some((t) => t.id === id)) choose(undefined);
      go("local");
      query("#" + id);
      select(id);
      focusRow(-1);
      if (!lib.beatport?.byId.has(id)) {
        recover({
          id,
          title: "",
          artist: "",
          key: "",
          bpm: 0,
          seconds: 0,
          isrc: "",
          label: "",
        });
        report("New track number. Choose a local recording to link it.");
      }
    });
  }
  function runSearch() {
    const trimmed = term.trim();
    if (!trimmed) return;
    if (!isLink(trimmed) && !isNumber(trimmed))
      return loadPage({ op: "search", q: trimmed, page: 1 });
    work(async () => {
      const index = ++generation.current;
      const link = await parseLink(trimmed);
      const t = link.id;
      if (link.kind === "track") {
        const existing = lib.beatport?.byId.get(t);
        const track = existing
          ? info(existing)
          : await callBP<SourceTrack>("track", { track: t });
        if (generation.current !== index) return;
        display({ rows: [track], more: false, total: 1 });
        view(undefined);
        reset();
      } else {
        const group = {
          id: t,
          kind: link.kind,
          name:
            (link.kind === "curated"
              ? "Playlist"
              : link.kind[0].toUpperCase() + link.kind.slice(1)) +
            " #" +
            t,
        };
        const result = await callBP<Page<SourceTrack>>("tracks", {
          track: t,
          kind: link.kind,
          page: 1,
        });
        if (generation.current !== index) return;
        display(result);
        view({ op: "tracks", page: 1, group });
        navigate("lists");
        reset();
      }
    });
  }
  const download = (tracks: string[]) =>
    work(async () => {
      const res = await callBP<{ added: number; paused: boolean }>("download", {
        tracks,
        quality: format,
      });
      ask(undefined);
      report(
        res.paused
          ? "Added to the paused queue. Resume in Downloads."
          : !res.added
            ? "Already in the queue"
            : res.added === 1
              ? "Track queued"
              : res.added.toLocaleString() + " tracks queued",
      );
      await update();
    });
  const save = (g: Batch) =>
    work(async () => {
      const r = await callBP<{ count: number; skipped: number }>(
        "save_playlist",
        { kind: g.kind, track: g.id, name: g.name },
      );
      await ready();
      choose("bp-" + g.kind + "-" + g.id);
      go("local");
      report(
        "Saved " +
          r.count.toLocaleString() +
          " playlist entries" +
          (r.skipped
            ? ", left out " + r.skipped.toLocaleString() + " unavailable"
            : "") +
          ". Music downloads are separate.",
      );
    });
  const account = activity?.account,
    scan = activity?.scan,
    task = activity?.task;
  function pagination(localPage: boolean) {
    const pageNumber = localPage
      ? Math.floor(start / perPage) + 1
      : (remote?.page ?? 1);
    const more = localPage
      ? start + shown.length < rows.length
      : !!(catalog ?? playlists)?.more;
    const set = (direction: number) => {
      if (localPage) {
        turn(pageNumber + direction - 1);
        select(undefined);
      } else if (remote) loadPage({ ...remote, page: remote.page + direction });
    };
    if (!more && pageNumber === 1) return null;
    return (
      <div className="bpPager">
        <button
          className="bare"
          disabled={busy || pageNumber <= 1}
          aria-label="Previous page"
          onClick={() => set(-1)}
        >
          <Icon name="arrow" reverse />
        </button>
        <span>
          {localPage
            ? (start + 1).toLocaleString() +
              "–" +
              (start + shown.length).toLocaleString() +
              " of " +
              rows.length.toLocaleString()
            : "Page " + pageNumber}
        </span>
        <button
          className="bare"
          disabled={busy || !more}
          aria-label="Next page"
          onClick={() => set(1)}
        >
          <Icon name="arrow" />
        </button>
      </div>
    );
  }
  const summary =
    task && task.active
      ? task.complete + task.skipped + task.errors.length + " / " + task.total
      : activity?.waiting.length
        ? "Paused"
        : undefined;
  const viewSettings = () => {
    if (busy || tab === "account") return;
    // Keep the selected recording when opening sign-in from a missing file.
    // The Playlists sign-in should continue straight to that account's lists.
    resume(tab === "lists" || (tab === "local" && selected) ? tab : "search");
    showFolders(false);
    warn("");
    report("");
    navigate("account");
  };
  // The Catalog needs a signed-in account.
  const tabs = nav.filter(([id]) => id !== "search" || on("beatport_signin"));
  const offline =
    tab !== "local" && tab !== "account" && tab !== "queue" && !account?.signed;
  return (
    <Pop
      title="Beatport"
      close={close}
      heading={
        <div className="bpHeading">
          <Icon name="disc" size={25} />
          <h2>Beatport</h2>
          <div />
          {account?.lab && <small>Offline test</small>}
          {account && (
            <button
              className="bare"
              data-id="bp-account"
              onClick={viewSettings}
            >
              {account.signed ? (
                <>
                  <span className="bpLight" />
                  Connected
                </>
              ) : account.signing ? (
                "Signing in…"
              ) : account.configured ? (
                "Sign in"
              ) : (
                "Local files"
              )}
              <Icon name="settings" size={16} />
            </button>
          )}
        </div>
      }
    >
      <div className="bpStudio">
        <nav aria-label="Beatport sections">
          {tabs.map(([id, icon, label]) => (
            <button
              className="bare"
              key={id}
              data-id={"bp-tab-" + id}
              aria-pressed={id === tab}
              disabled={busy && id !== tab}
              onClick={() => selectTab(id)}
            >
              <Icon name={icon} />
              {label}
              {id === "queue" && summary && <strong>{summary}</strong>}
            </button>
          ))}
        </nav>
        {folders ? (
          <MusicFolders
            back={() => showFolders(false)}
            once={matchFolder}
            disabled={busy || task?.active}
          />
        ) : activity && tab === "account" ? (
          <BeatportPreferences
            purchaseStatus={purchaseStatus}
            activity={activity}
            quality={format}
            qualityChange={(q) => {
              qualityChange(q);
              localStorage.setItem("bpQuality", q);
            }}
            work={work}
            update={update}
            connected={async () => {
              if (initial.syncPlaylists) navigate("lists");
              else if (resumeTab === "local") navigate("local");
              else if (resumeTab === "lists")
                await fetchPage({ op: "playlists", page: 1 });
              else go("search");
            }}
            warn={warn}
            busy={busy}
          />
        ) : activity && tab === "queue" ? (
          <Downloads
            activity={activity}
            work={work}
            update={update}
            quality={format}
            library={lib.beatport}
            busy={busy || checking}
            locate={(track) => {
              choose(undefined);
              go("local");
              recover(track);
              query(track.id);
              select(track.id);
              focusRow(-1);
              turn(undefined);
            }}
          />
        ) : checking ? (
          <div className="bpEmpty" role="status" data-id="bp-indexing">
            <Icon name="library" size={32} />
            <h3>Checking your library</h3>
            <p>Looking for Beatport tracks you already have on disk.</p>
          </div>
        ) : tab === "lists" && !current && (!playlists || !account?.signed) ? (
          <BeatportLists
            lib={lib}
            signed={!!account?.signed}
            configured={!!account?.configured}
            busy={busy}
            open={(key) => {
              choose(key);
              go("local");
            }}
            account={account?.signed ? openLists : viewSettings}
            sync={account?.signed ? activity?.sync : undefined}
            work={work}
            update={update}
          />
        ) : offline ? (
          <div className="bpEmpty">
            <Icon name={tab === "lists" ? "playlist" : "search"} size={32} />
            <h3>
              {tab === "lists" ? "Your Beatport playlists" : "Search Beatport"}
            </h3>
            <p>
              Sign in to browse the catalog and open your online playlists. Your
              saved lists are under Playlists.
            </p>
            <button
              className="primary"
              data-id="bp-sign"
              onClick={viewSettings}
            >
              {account?.configured ? "Sign in" : "Connection settings"}
            </button>
          </div>
        ) : (
          <>
            {((activeSource && tab === "local") || current) && (
              <div className="bpGroup">
                <button
                  aria-label="Back to playlists"
                  data-id="bp-back-to-lists"
                  className="bare"
                  disabled={busy}
                  onClick={() =>
                    tab === "local" ? selectTab("lists") : openLists()
                  }
                >
                  <Icon name="arrow" reverse />
                </button>
                <h3>{current?.name ?? activeSource?.name}</h3>
                {tab === "local" &&
                  (activeSource?.note || activeSource?.warning) && (
                    <small
                      className={
                        "bpGroupNote" + (activeSource.warning ? " bpWarn" : "")
                      }
                    >
                      {[activeSource.note, activeSource.warning]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  )}
                {current && account?.signed && (
                  <button
                    data-id="bp-save"
                    onClick={() => save(current)}
                    disabled={busy || !account?.signed}
                  >
                    <Icon name={tab === "local" ? "reset" : "plus"} />
                    {tab === "local" ? "Sync playlist" : "Save playlist"}
                  </button>
                )}
                {tab === "local" &&
                  saved &&
                  // Rekordbox owns its cached lists, and a signed-in sync
                  // would bring an account list back.
                  !activeSource?.key.startsWith("bp-rekordbox-") &&
                  !(account?.signed && saved.kind === "playlist") && (
                    <button
                      className="bare"
                      data-id="bp-forget"
                      onClick={() => ask("forget")}
                    >
                      Remove…
                    </button>
                  )}
              </div>
            )}
            {tab === "local" && (
              <div className="bpFilter">
                <label>
                  <Icon name="search" size={15} />
                  <input
                    type="search"
                    value={q}
                    data-id="bp-library-search"
                    onPaste={(e) => {
                      const text = e.clipboardData.getData("text/plain").trim();
                      if (isLink(text) && !pending.current) {
                        e.preventDefault();
                        findReference(text);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.nativeEvent.isComposing)
                        return;
                      const text = q.trim();
                      if (isLink(text) || isNumber(text)) {
                        e.preventDefault();
                        findReference(text);
                      }
                    }}
                    onChange={(e) => {
                      generation.current++;
                      warn("");
                      report("");
                      query(e.target.value);
                      turn(0);
                      select(undefined);
                      ask(undefined);
                    }}
                    aria-label="Search Beatport library"
                    placeholder="Title, artist, ID or link"
                  />
                </label>
                {(Object.keys(local.counts) as Filter[])
                  .filter(
                    (f) =>
                      f !== "Possible copies" ||
                      local.counts[f] ||
                      filter === f,
                  )
                  .map((f) => (
                    <button
                      key={f}
                      className="bare"
                      aria-pressed={filter === f}
                      data-id={"bp-filter-" + f}
                      onClick={() => {
                        limit(f);
                        turn(0);
                        select(undefined);
                        ask(undefined);
                      }}
                    >
                      {f}
                      <small>{local.counts[f].toLocaleString()}</small>
                    </button>
                  ))}
              </div>
            )}
            {tab === "search" && (
              <form
                className="bpSearch"
                onSubmit={(e) => {
                  e.preventDefault();
                  runSearch();
                }}
              >
                <input
                  aria-label="Search Beatport catalog"
                  placeholder="Title, artist, track ID or Beatport link"
                  value={term}
                  onChange={(e) => search(e.target.value)}
                />
                <button
                  type="submit"
                  data-id="bp-search"
                  className="primary"
                  disabled={busy || !term.trim()}
                >
                  <Icon name="search" />
                  Search
                </button>
              </form>
            )}
            {tab === "lists" && !current ? (
              <div className="bpLists">
                <div className="bpLine">
                  <button
                    className="bare"
                    data-id="bp-back-local"
                    onClick={() => selectTab("lists")}
                  >
                    <Icon name="arrow" reverse /> On this computer
                  </button>
                  <h3>Online playlists</h3>
                </div>
                {playlists?.rows.map((l) => (
                  <button
                    key={l.id}
                    data-bp-list={l.id}
                    className="bare"
                    onClick={() =>
                      loadPage({
                        op: "tracks",
                        page: 1,
                        group: { kind: "playlist", id: l.id, name: l.name },
                      })
                    }
                  >
                    <Icon name="playlist" />
                    <b>{l.name}</b>
                    <small>{l.count != null ? l.count + " tracks" : ""}</small>
                    <Icon name="arrow" />
                  </button>
                ))}
                {!busy && !playlists?.rows.length && <p>No playlists found.</p>}
                {pagination(false)}
              </div>
            ) : (
              <div className="bpSplit">
                <div className="bpShelf">
                  {shown.length ? (
                    <>
                      <div className="bpLabels bpGrid">
                        <span>Track</span>
                        <span>BPM</span>
                        <span>Key</span>
                        <span>Length</span>
                        <span>File</span>
                      </div>
                      <div
                        className="bpRows"
                        ref={rowArea}
                        key={tab + start + filter + q + (remote?.page ?? 0)}
                      >
                        {shown.map((t, i) => {
                          const match = lib.beatport?.byId.get(t.id);
                          return (
                            <button
                              className="bare bpGrid"
                              key={t.id + "-" + i}
                              data-bp-track={t.id}
                              onDoubleClick={() => {
                                if (
                                  !busy &&
                                  !checking &&
                                  recoveryDeck(initial, t.id, nextDeck) !==
                                    undefined &&
                                  match &&
                                  isReady(match)
                                )
                                  onLoad?.(match);
                              }}
                              onClick={() => {
                                select(t.id);
                                focusRow(i);
                                ask(undefined);
                              }}
                              aria-pressed={marked === i}
                            >
                              <span>
                                <b>{t.title || "Beatport #" + t.id}</b>
                                <small>{t.artist}</small>
                              </span>
                              <span>{t.bpm ? tempo(t.bpm) : ""}</span>
                              <span {...keyHint(t.key, camelot)}>
                                {displayKey(t.key, camelot)}
                              </span>
                              <span>
                                {t.seconds ? clock(t.seconds * HZ) : ""}
                              </span>
                              <span
                                className={
                                  isReady(match)
                                    ? "bpGreen"
                                    : needsReview(match) || possible.has(t.id)
                                      ? "bpWarn"
                                      : ""
                                }
                              >
                                {possible.has(t.id)
                                  ? "Possible"
                                  : fileLabel(match)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="bpEmpty">
                      <Icon
                        name={tab === "search" ? "search" : "disc"}
                        size={32}
                      />
                      <h3>
                        {tab === "search" && !catalog
                          ? "Find your next track"
                          : tab === "local" && !tracks.length
                            ? "Bring in your Beatport tracks"
                            : "No tracks here"}
                      </h3>
                      {tab === "local" && !tracks.length ? (
                        <>
                          <p>
                            Choose where you keep your music. Selecta checks for
                            local copies in the background.
                          </p>
                          <button
                            disabled={busy || task?.active}
                            className="primary"
                            data-id="bp-music-folders"
                            onClick={() => showFolders(true)}
                          >
                            <Icon name="folder" />
                            Music folders…
                          </button>
                        </>
                      ) : tab === "local" ? (
                        <button onClick={reset}>Clear filters</button>
                      ) : null}
                    </div>
                  )}
                  <div className="bpFoot">
                    {tab === "local" && tracks.length > 0 && (
                      <button
                        data-id="bp-music-folders"
                        className="bare"
                        onClick={() => showFolders(true)}
                        disabled={busy || task?.active}
                      >
                        <Icon name="folder" />
                        Music folders…
                      </button>
                    )}
                    {pagination(tab === "local")}
                    {account?.signed &&
                      tab === "local" &&
                      (missing.length > 1 ||
                        (activeSource && missing.length > 0)) && (
                        <button
                          disabled={busy || task?.active}
                          data-id="bp-batch"
                          onClick={() => ask("download")}
                        >
                          <Icon name="update" />
                          Download {missing.length.toLocaleString()}{" "}
                          {missing.length === 1 ? "file" : "files"}…
                        </button>
                      )}
                  </div>
                </div>
                {selected && activity && (
                  <Recording
                    key={selected.id}
                    track={selected}
                    onLoad={onLoad}
                    nextDeck={recoveryDeck(initial, selected.id, nextDeck)}
                    inRoom={inRoom}
                    optionsFor={optionsFor}
                    forPlaylist={initial.item?.id === selected.id}
                    lib={lib}
                    activity={activity}
                    work={work}
                    busy={busy}
                    camelot={camelot}
                    download={download}
                    ready={ready}
                    warn={warn}
                  />
                )}
              </div>
            )}
          </>
        )}
        {confirm === "download" ? (
          <div className="bpConfirm">
            Download {missing.length.toLocaleString()} missing{" "}
            {missing.length === 1 ? "file" : "files"}? Repeats count once. Skips
            local files, possible copies and tracks awaiting review.
            <button className="bare" onClick={() => ask(undefined)}>
              Cancel
            </button>
            <button
              className="primary"
              data-id="bp-batch-yes"
              disabled={busy}
              onClick={() => download(missing)}
            >
              Download
            </button>
          </div>
        ) : confirm === "forget" && saved ? (
          <div className="bpConfirm">
            Remove the saved playlist here? Files and the Beatport playlist stay
            unchanged.
            <button className="bare" onClick={() => ask(undefined)}>
              Cancel
            </button>
            <button
              data-id="bp-forget-yes"
              onClick={() =>
                work(async () => {
                  await callBP("forget_playlist", {
                    track: saved.id,
                    kind: saved.kind,
                  });
                  choose(undefined);
                  await ready();
                  go("local");
                })
              }
            >
              Remove
            </button>
          </div>
        ) : (
          <div className="bpMessage" role="status">
            <span className={error ? "bpWarn" : ""}>
              {scan
                ? scan.cancel
                  ? "Stopping…"
                  : scan.total
                    ? "Checking files · " +
                      scan.completed.toLocaleString() +
                      " / " +
                      scan.total.toLocaleString()
                    : "Finding audio files…"
                : busy
                  ? "Working…"
                  : error ||
                    message ||
                    (task?.active
                      ? task.title || "Downloading…"
                      : tab !== "queue" &&
                          task?.errors.some(
                            (e) => !isReady(lib.beatport?.byId.get(e.id)),
                          )
                        ? "Some downloads need attention. See Downloads."
                        : "")}
            </span>
            {scan && (
              <button
                className="bare"
                data-id="bp-stop-scan"
                disabled={scan.cancel}
                onClick={() =>
                  void callBP("cancel_scan")
                    .then(update)
                    .catch((e) => warn(String(e)))
                }
              >
                Stop checking
              </button>
            )}
            {summary && tab !== "queue" && (
              <button className="bare" onClick={() => go("queue")}>
                <Icon name="update" size={13} />
                {summary}
              </button>
            )}
            <button data-id="bp-done" className="bare" onClick={close}>
              {initial.item ? "Back to playlist" : "Back to decks"}
              <Icon name="arrow" size={13} />
            </button>
          </div>
        )}
      </div>
    </Pop>
  );
});
