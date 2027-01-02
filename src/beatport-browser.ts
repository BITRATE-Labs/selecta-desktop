import { useEffect, useRef, useState } from "react";
import { type Library, type Song, type Side } from "./api";
import { useSetting } from "./settings-store";
import { useBeatportActivity } from "./beatport-activity";
import { usePurchases } from "./beatport-purchases";
import {
  findSource,
  useTrackResults,
  useVisiblePage,
  type PageRequest,
  type Tab,
  type Filter,
} from "./beatport-results";
import {
  callBP,
  useReadFirst,
  useFollowPlaylist,
  info,
  type Quality,
  type EntryPoint,
  type SourceTrack,
  type Page,
  type RemoteList,
  type Batch,
} from "./beatport";

export type BeatportProps = {
  initial: EntryPoint;
  lib: Library;
  close: () => void;
  reload: () => Promise<void>;
  checking: boolean;
  /** The Rekordbox library could not be opened. */
  linkedFailed: boolean;
  onLoad?: (song: Song) => void;
  nextDeck?: Side;
  inRoom: boolean;
  camelot: boolean;
};
type Remote = {
  op: "tracks" | "search" | "playlists";
  page: number;
  group?: Batch;
  q?: string;
};
type StoreLink = { kind: Batch["kind"] | "track"; id: string };
export const isLink = (text: string) =>
  /^(?:https?:|www\.|beatport\.com|beatport:|\/v4\/)/i.test(text);
export const isNumber = (text: string) => /^[0-9]+$/.test(text);
const parseLink = (text: string) => callBP<StoreLink>("parse", { text });
// A list read from Rekordbox's cache syncs as the account playlist with the
// same ID. The backend keeps both if the account's list is another one.
function toBatch(key: string, name: string): Batch | undefined {
  const match =
    /^bp-(playlist|curated|chart|release|rekordbox)-([1-9]\d{0,9})$/.exec(key);
  if (!match) return undefined;
  const kind = match[1] === "rekordbox" ? "playlist" : match[1];
  return { kind: kind as Batch["kind"], id: match[2], name };
}

export function useBeatportBrowser(props: BeatportProps) {
  const { initial, lib, reload } = props;
  const jobs = useBeatportActivity(initial.problem);
  const { activity, busy, report, warn, update, work } = jobs;
  const generation = useRef(0);
  const [folders, showFolders] = useState(false);
  const purchaseStatus = usePurchases(activity?.purchases, reload, report);
  const [tab, navigate] = useState<Tab>(
      initial.syncPlaylists ? "lists" : initial.downloads ? "queue" : "local",
    ),
    [resumeTab, resume] = useState<Tab>("search"),
    [filter, limit] = useState<Filter>("All"),
    [q, query] = useState(""),
    // The page asked for. Each choice of what to show counts one up, and only
    // then may the rows on screen change while playlists are still read.
    [page, setPage] = useState<PageRequest>({ view: 0 }),
    [selection, select] = useState(initial.track || initial.item?.id),
    [occurrence, focusRow] = useState(-1);
  const [source, choose] = useState(initial.playlist);
  const format = useSetting("beatport.quality") as Quality;
  const [recovery, recover] = useState<SourceTrack>();
  const [term, search] = useState(""),
    [remote, view] = useState<Remote>(),
    [catalog, display] = useState<Page<SourceTrack>>(),
    [playlists, offer] = useState<Page<RemoteList>>(),
    [confirm, ask] = useState<string>();
  const turn = (at?: number) => setPage(({ view }) => ({ view: view + 1, at }));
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
  }, [activity, update, warn]);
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

  const activeSource = findSource(lib, source);
  useReadFirst(tab === "local" ? activeSource : undefined);
  useFollowPlaylist(source, lib.catalog?.beatport?.sets, choose);
  const sync = activity?.account.signed ? activity.sync : undefined;
  const saved = activeSource && toBatch(activeSource.key, activeSource.name);
  const current = tab === "local" ? saved : remote?.group;

  const results = useTrackResults({
    lib,
    initial,
    activeSource,
    recovery,
    tab,
    catalog,
    q,
    filter,
  });
  const { rows, tracks } = results;
  const visible = useVisiblePage({
    tab,
    rows,
    allowed: results.allowed,
    selection,
    page,
    occurrence,
    sync,
    folders,
  });
  const { selected } = visible;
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
        if (!has(key)) throw Error("Not saved here. Open it in Catalog.");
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
        report("Choose a local file to link");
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
          (r.skipped
            ? " · " + r.skipped.toLocaleString() + " unavailable"
            : ""),
      );
    });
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

  function changeQuery(value: string) {
    generation.current++;
    warn("");
    report("");
    query(value);
    turn(0);
    select(undefined);
    ask(undefined);
  }
  function changeFilter(f: Filter) {
    limit(f);
    turn(0);
    select(undefined);
    ask(undefined);
  }
  function locate(track: SourceTrack) {
    choose(undefined);
    go("local");
    recover(track);
    query(track.id);
    select(track.id);
    focusRow(-1);
    turn(undefined);
  }
  async function connected() {
    if (initial.syncPlaylists) navigate("lists");
    else if (resumeTab === "local") navigate("local");
    else if (resumeTab === "lists")
      await fetchPage({ op: "playlists", page: 1 });
    else go("search");
  }

  return {
    props,
    jobs,
    purchaseStatus,
    format,
    ready,
    matchFolder,
    folders,
    showFolders,
    account: activity?.account,
    sync,
    tab,
    selectTab,
    viewSettings,
    connected,
    go,
    locate,
    activeSource,
    saved,
    current,
    choose,
    openLists,
    save,
    search: { term, search, runSearch, remote, playlists, catalog, loadPage },
    library: { q, filter, changeQuery, changeFilter, findReference, reset },
    results,
    visible,
    page,
    turn,
    select,
    focusRow,
    confirm,
    ask,
  };
}
export type BeatportBrowser = ReturnType<typeof useBeatportBrowser>;
