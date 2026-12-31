import { useEffect, useRef, useState, type ReactNode } from "react";
import { Empty, Failed } from "./empty";
import type { EntryPoint } from "./beatport";
import { send, type Library } from "./api";
import { Icon } from "./icons";
import { BackToLibrary, SelectaSurface } from "./selecta-surface";
import {
  SelectaSignIn,
  useAccountSelection,
  type Status,
} from "./selecta-account";
import { Transfers, VaultPanel, type Keep, type Moves } from "./selecta-vault";
import type { Batch } from "./sync-pause";
import {
  changes,
  downloads,
  findLocal,
  isName,
  localWrite,
  matchLocal,
  newName,
  readGroups,
  readPage,
  readPlaylist,
  readVault,
  SelectaError,
  withVault,
  type Group,
  type Groups,
  type Kind,
  type Local,
  type Page,
  type Preview,
  type Person,
  type Row,
} from "./selecta-data";
import {
  vaultAccount,
  chooseVault,
  useVault,
  toggleVaultPause,
} from "./vault-state";
import {
  hideProgress,
  resetSync,
  stopSync,
  sync,
  useSync,
} from "./selecta-sync";
import { PlaylistSave } from "./selecta-save";
import { FriendsPanel } from "./selecta-people";
import { PlaylistReview } from "./selecta-review";
import { AccountTabs, PlaylistNav, type Tab } from "./selecta-navigation";
import { AllowRest } from "./selecta-allow";
import "./selecta.css";

type Job =
  "disconnect" | "browse" | "search" | "match" | "save" | "download" | "vault";
type Open = { preview: Preview; lists: Local[] };

const fallback = {
  vault: "Couldn’t reach your vault. Try again.",
  download: "Couldn’t verify every file. Refresh and retry.",
  disconnect: "Couldn’t disconnect. Close the app to end the session.",
  browse: "Couldn’t list playlists. Try again.",
  search: "Couldn’t list playlists. Try again.",
  match: "Couldn’t check every track. Refresh.",
  save: "Couldn’t save. Refresh and try again.",
};
const words = (count: number) => count + (count === 1 ? " track" : " tracks");
async function playlistPage(
  signal: AbortSignal,
  tab: Kind,
  selectedGroup?: Group,
  from?: Person,
  next?: Page,
) {
  const theirs = () =>
    next?.rows.filter((row) => row.owner === from?.id).length ?? 0;
  let pages = 0;
  const had = theirs();
  // The service lists everyone's together, so read on until this friend
  // has a page of their own.
  do {
    pages++;
    const raw = await send<unknown>("selecta", {
      op: selectedGroup ? "group" : "list",
      groupId: selectedGroup?.id,
      kind: tab,
      cursor: next?.cursor ?? null,
    });
    signal.throwIfAborted();
    next = readPage(raw, next);
  } while (from && next.cursor && pages < 10 && theirs() < had + 20);
  return next;
}

/** What the sync is doing, or how it ended. Closing it lasts until then, or
 * until other files have been transferred. */
function SyncProgress({
  moves,
  act,
  batch,
}: {
  moves?: Moves;
  act: (request: object) => void;
  batch?: Batch;
}) {
  const { running, text, problems, hidden, seen } = useSync();
  const active = running || !!moves?.running;
  const last = moves?.transfers.at(-1)?.number;
  // Work can start and end while this page is closed or between two looks.
  const closed = hidden === active && (active || !last || last === seen);
  useEffect(() => {
    if (hidden !== undefined && hidden !== active) hideProgress();
  }, [hidden, active]);
  if (closed || !(text || moves?.transfers.length)) return null;
  return (
    <div className="selActivity">
      <div>
        {text && (
          <div className="selSync" data-id="sync-state" role="status">
            <b>Playlists · {text}</b>
            {problems.map((p, i) => (
              <small className="selBad" key={i}>
                {p}
              </small>
            ))}
          </div>
        )}
        {moves && (
          <Transfers moves={moves} act={act} syncing={running} batch={batch} />
        )}
      </div>
      <button
        className="bare"
        data-id="sync-hide"
        aria-label="Hide sync progress"
        data-hint="Hide sync progress"
        onClick={() => hideProgress(active, last)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

export function Selecta({
  libraryHost,
  close,
  reload,
  recording,
  catalog,
  openPlaylist,
}: {
  libraryHost?: HTMLElement | null;
  close: () => void;
  reload: () => void;
  recording: (entry: EntryPoint, back: () => void) => ReactNode;
  catalog: Library["catalog"];
  openPlaylist: (key: string) => void;
}) {
  const selection = useAccountSelection((request) => {
    if (!request.vault || kind === "vault") return;
    if (job && !["browse", "search", "match"].includes(job)) return;
    showPanel("vault");
  });
  const [reviewWhole, review] = useState(!!selection?.whole);
  const [keep, chooseKeep] = useState<Keep | undefined>(selection?.keep);
  const dropKeep = () => chooseKeep(undefined);
  const [linking, link] = useState<Row>();
  const [state, configure] = useState<Status>();
  const [job, busy] = useState<Job>();
  const [problem, warn] = useState("");
  const [attempt, again] = useState(0);
  const [arrived, arrive] = useState(false);
  const [page, setPage] = useState<Page>();
  const [friend, showFriend] = useState<Person>();
  const [kind, choose] = useState<Tab | undefined>(
    keep || selection?.vault
      ? "vault"
      : selection?.friends
        ? "friends"
        : undefined,
  );
  const syncing = useSync();
  const cloud = useVault();
  useEffect(() => {
    if (state) vaultAccount(state);
  }, [state]);
  const [moves, watch] = useState<Moves>();
  const [landed, land] = useState(0);
  const [groups, listGroups] = useState<Groups>();
  const [group, selectGroup] = useState<Group>();
  const [filter, search] = useState("");
  const [selected, select] = useState<string>();
  const [view, show] = useState<Open>();
  const [progress, count] = useState("");
  const [waiting, queue] = useState(false);
  const [name, rename] = useState("");
  const [saved, result] = useState("");
  const [confirming, confirm] = useState(false);
  const [stale, markStale] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => {
    let mounted = true;
    send<Status>("selecta", { op: "session" })
      .then((info) => {
        if (!mounted) return;
        if (!info.configured) resetSync();
        configure(info);
        // A saved sign-in opens without the network. Check it, and pick up a
        // changed name or permission, while the playlists are being chosen.
        if (info.configured && !info.lab)
          send<Status>("selecta", { op: "account" })
            .then((fresh) => mounted && configure(fresh))
            .catch((e) => mounted && void lost(e));
      })
      .catch(() => {
        if (mounted) warn("Couldn’t open your account");
      });
    return () => {
      mounted = false;
      task.current?.abort();
    };
    // Once for each opening. The callbacks only set state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  // The queue belongs to the app and goes on without this window.
  const online = !!state?.configured && !state.lab;
  // Enter through the library at the exact linked playlist. The desktop
  // exposes only links belonging to the signed-in account.
  const connected = useRef(false);
  useEffect(() => {
    const signedIn = !!state?.configured;
    if (connected.current === signedIn) return;
    connected.current = signedIn;
    if (!signedIn || kind) return;
    const key = selection?.playlistKey;
    const source = key && catalog?.selecta_links?.[key]?.source;
    if (source) open(source);
    else browse("owned");
  });
  const finished = useRef<() => void>(() => {});
  finished.current = () => {
    reload();
    land((n) => n + 1);
    if (selected && view && !job) open(selected);
  };
  const running = useRef(false);
  const landing = (next: Moves) => {
    watch(next);
    const pending = next.running || !!next.held;
    if (running.current && !pending) finished.current();
    running.current = pending;
  };
  const settle = useRef(landing);
  settle.current = landing;
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  useEffect(() => {
    if (!online) return;
    let timer: number;
    let mounted = true;
    const ask = () => {
      send<Moves>("selecta_vault", { op: "status" })
        .then((next) => {
          if (mounted) settle.current(next);
        })
        .catch(() => {})
        .finally(() => {
          if (mounted) timer = window.setTimeout(ask, 700);
        });
    };
    ask();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [online]);
  function act(request: object) {
    warn("");
    const { op, ids, alone, entries } = request as {
      op: string;
      ids?: string[];
      alone?: boolean;
      entries?: string[];
    };
    if (
      !alone &&
      (op === "keep" ||
        op === "get" ||
        (cloud.working && op === "stop") ||
        (op === "retry" && cloud.plan.paused))
    ) {
      const edit =
        op === "keep"
          ? { uploads: ids, paused: false }
          : op === "get"
            ? { downloads: entries, paused: false }
            : { paused: op === "stop" };
      void chooseVault(edit).catch((e) => warn(String(e)));
      return;
    }
    // Starting answers when the whole queue is done. The poll shows it on the
    // way, and may miss a short one altogether.
    void send<Moves>("selecta_vault", { ...request, member: state?.member })
      .then((next) => {
        if (!shown.current) return;
        running.current = true;
        settle.current(next);
      })
      .catch((e) => warn(String(e)));
  }
  function showPanel(tab: "vault" | "friends") {
    stop();
    showFriend(undefined);
    warn("");
    result("");
    setPage(undefined);
    listGroups(undefined);
    selectGroup(undefined);
    select(undefined);
    show(undefined);
    choose(tab);
  }
  function reset() {
    resetSync();
    showFriend(undefined);
    watch(undefined);
    show(undefined);
    setPage(undefined);
    listGroups(undefined);
    selectGroup(undefined);
    search("");
    choose(undefined);
    select(undefined);
    rename("");
  }
  // The key may have expired or been removed on the website. The desktop has
  // already forgotten it, so offer the sign-in again.
  async function lost(error: unknown) {
    const info = await send<Status>("selecta", { op: "session" });
    configure(info);
    if (info.configured) return;
    reset();
    dropKeep();
    reload();
    warn(String(error));
  }
  function refused(error: unknown) {
    void lost(error).catch(() => {});
  }
  function run(mode: Job, fn: (s: AbortSignal) => Promise<void>) {
    // Anything the DJ picks comes before reading on for a search.
    if (job === "search") stop();
    if (task.current) return;
    const current = new AbortController();
    task.current = current;
    busy(mode);
    warn("");
    result("");
    confirm(false);
    count("");
    void fn(current.signal)
      .catch((error) => {
        if (current.signal.aborted) return;
        warn(
          error instanceof SelectaError
            ? error.message
            : typeof error === "string"
              ? error
              : fallback[mode],
        );
        void lost(error).catch(() => {});
        if (mode === "save" || mode === "download") markStale(true);
      })
      .finally(() => {
        if (task.current === current && !current.signal.aborted) {
          task.current = null;
          busy(undefined);
          arrive(false);
        }
      });
  }
  function stop() {
    task.current?.abort();
    task.current = null;
    busy(undefined);
    count("");
  }
  function disconnect() {
    run("disconnect", async (signal) => {
      stopSync();
      const info = await send<Status>("selecta", { op: "disconnect" });
      signal.throwIfAborted();
      reset();
      review(false);
      dropKeep();
      reload();
      configure(info);
      if (info.revoked === false)
        warn(
          "Signed out here. Remove this computer under Keys on trackselecta.com when you’re online.",
        );
    });
  }
  function browse(
    tab: Kind,
    more = false,
    selectedGroup?: Group,
    from?: Person,
  ) {
    run("browse", async (signal) => {
      if (!more) {
        choose(tab);
        if (!selectedGroup) listGroups(undefined);
        selectGroup(selectedGroup);
        showFriend(from);
        search("");
        setPage(undefined);
        select(undefined);
        show(undefined);
      }
      if (tab === "groups" && !selectedGroup) {
        const raw = await send<unknown>("selecta", {
          op: "groups",
          cursor: more ? groups?.cursor : null,
        });
        signal.throwIfAborted();
        const next = readGroups(raw, more ? groups : undefined);
        listGroups(next);
        if (more && group) return;
        // Fetch summaries only. Matching files can wait for a playlist click.
        const first = next.rows.find((g) => !g.closed) ?? next.rows[0];
        if (first) {
          selectGroup(first);
          setPage(await playlistPage(signal, tab, first));
        }
        return;
      }
      const next = await playlistPage(
        signal,
        tab,
        selectedGroup,
        from,
        more ? page : undefined,
      );
      setPage(next);
    });
  }
  // A search covers every playlist, so read the pages it has not seen yet. A
  // problem or an open playlist leaves the rest to Load more.
  const searching = !!filter.trim() && !!page?.cursor && !problem && !selected;
  useEffect(() => {
    if (!searching || !page || job) return;
    if (!kind || kind === "friends" || kind === "vault") return;
    run("search", async (signal) =>
      setPage(await playlistPage(signal, kind, group, friend, page)),
    );
  });
  function open(source: string) {
    run("match", async (signal) => {
      const prior = selected === source && view ? name : undefined;
      select(source);
      show(undefined);
      queue(false);
      markStale(false);
      await compare(source, signal, prior);
    });
  }
  async function compare(source: string, signal: AbortSignal, prior?: string) {
    const raw = await send<unknown>("selecta", {
      op: "get",
      crateId: source,
    });
    signal.throwIfAborted();
    const playlist = readPlaylist(raw, source);
    const lib = await send<Library>("library");
    signal.throwIfAborted();
    let preview = await matchLocal(
      playlist,
      lib.songs,
      (fileId) => send<unknown>("selecta", { op: "track", fileId }),
      signal,
      (n, total) => count(n + " / " + total),
      lib.catalog?.beatport?.pinned,
    );
    signal.throwIfAborted();
    if (
      state?.vault &&
      !state.lab &&
      !playlist.groupId &&
      preview.rows.some((r) => /missing|unverified/.test(r.reason ?? ""))
    ) {
      // The playlist is still useful if the vault can't be read.
      const raw = await send<unknown>("selecta_vault", { op: "list" }).catch(
        () => undefined,
      );
      signal.throwIfAborted();
      if (raw) preview = withVault(preview, readVault(raw).folders, lib.songs);
    }
    const lists = lib.catalog?.playlists ?? [];
    const mine = lists.find(
      (l) => lib.catalog?.selecta_links?.[l.key]?.source === source,
    );
    rename(prior ?? mine?.name ?? newName(lists, playlist.name));
    show({ preview, lists });
  }
  const preview = view?.preview;
  const linked =
    preview &&
    catalog?.playlists?.find(
      (list) =>
        catalog.selecta_links?.[list.key]?.source === preview.playlist.id,
    );
  const existing = view && findLocal(view.lists, name);
  const difference = preview && existing && changes(existing, preview.ids);
  const files = preview && state?.vault ? downloads(preview) : [];
  function download() {
    if (!preview || job || !files.length || stale) return;
    run("download", async (signal) => {
      const cancel = () => {
        void send("selecta", { op: "cancel_download" }).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        for (const [i, file] of files.entries()) {
          signal.throwIfAborted();
          count("Saving " + (i + 1) + " of " + files.length + "…");
          const result = await send<{ id: string }>("selecta_download", file);
          signal.throwIfAborted();
          if (result.id !== file.fileSha)
            throw new SelectaError("The edit changed. Refresh this playlist.");
        }
        count("Checking matches…");
        await compare(preview.playlist.id, signal, name);
        queue(false);
      } finally {
        signal.removeEventListener("abort", cancel);
        reload();
      }
    });
  }
  function save() {
    if (
      !preview ||
      !view ||
      job ||
      stale ||
      difference?.same ||
      !preview.ids.length ||
      !isName(name)
    )
      return;
    if (existing && !confirming) {
      confirm(true);
      return;
    }
    run("save", async (signal) => {
      const { id: source } = preview.playlist;
      const checked = await send<unknown>("selecta", {
        op: "get",
        crateId: source,
      });
      signal.throwIfAborted();
      const input = localWrite(preview, checked, name, existing);
      const applied = await send<{ name: string; count: number }>(
        "selecta_apply",
        { ...input, member: state?.member },
      );
      reload();
      signal.throwIfAborted();
      result(words(applied.count) + " saved to “" + applied.name + "”.");
      show({
        preview,
        lists: [
          ...view.lists.filter((l) => l !== existing),
          { name: applied.name, ids: preview.ids },
        ],
      });
    });
  }
  if (linking?.beatportId && selected) {
    const id = linking.beatportId;
    return recording(
      {
        track: id,
        item: {
          id,
          title: linking.title || "Beatport #" + id,
          artist: linking.artist,
          label: "",
          isrc: "",
          key: "",
          bpm: 0,
          seconds: 0,
        },
      },
      () => {
        link(undefined);
        open(selected);
      },
    );
  }
  function reviewPanel(state: Status) {
    if (kind === "friends" && state.member)
      return (
        <FriendsPanel
          close={close}
          member={state.member}
          refused={refused}
          playlists={(person) => browse("shared", false, undefined, person)}
        />
      );
    if (kind === "vault")
      return (
        <VaultPanel
          openTracks={state.lab ? undefined : () => openPlaylist("vault")}
          reviewWhole={reviewWhole}
          endReview={() => review(false)}
          keep={keep}
          dropKeep={dropKeep}
          run={(fn) => run("vault", fn)}
          busy={!!job}
          problem={problem}
          moves={moves}
          act={act}
          landed={landed}
        />
      );
    if (preview)
      return (
        <PlaylistReview
          inLibrary={linked ? () => openPlaylist(linked.key) : undefined}
          {...{
            preview,
            files,
            waiting,
            queue,
            link,
            stale,
            job,
            moves,
            act,
            download,
            progress,
            open,
            refused,
          }}
          member={state.member}
          stop={() => {
            stop();
            markStale(true);
          }}
        />
      );
    if (job === "browse" && arrived)
      return (
        <Empty
          icon="check"
          name={state.name ? "Signed in as " + state.name : "Signed in"}
          note="Getting playlists…"
        />
      );
    if (job === "match" || job === "browse")
      return (
        <Empty
          state="busy"
          name={
            job === "match" ? "Checking local files…" : "Getting playlists…"
          }
          note={progress}
        >
          <button onClick={stop} data-id="selecta-stop">
            Cancel
          </button>
        </Empty>
      );
    if (problem)
      return (
        <Failed
          problem={problem}
          id="selecta-refresh"
          retry={() =>
            selected
              ? open(selected)
              : browse(
                  !kind || kind === "friends" ? "owned" : kind,
                  false,
                  group,
                  friend,
                )
          }
        />
      );
    if (kind === "groups" && groups && !group)
      return <Empty icon="people" name="No groups yet" />;
    return (
      <Empty icon="playlist" name="Choose a playlist">
        {selected && (
          <button data-id="selecta-refresh" onClick={() => open(selected)}>
            <Icon name="reset" />
            Refresh
          </button>
        )}
      </Empty>
    );
  }

  const blocked = !!job && job !== "search";
  const host = !keep && !reviewWhole ? libraryHost : null;
  const listing = !!page && !selected;
  const area = kind === "vault" || kind === "friends" ? kind : "playlists";
  const barred = !!state?.more?.includes(area + ":read");
  const paused = cloud.sessionPaused || cloud.plan.paused;
  return (
    <SelectaSurface
      host={host}
      signIn={!!state && !state.configured && !state.lab}
      close={close}
    >
      <section className="selecta">
        {host && !state?.configured && (
          <div className="selLine selToolbar">
            <BackToLibrary close={close} />
          </div>
        )}
        {state?.configured ? (
          <>
            <div className="selLine selToolbar">
              {host && <BackToLibrary close={close} />}
              <AccountTabs
                {...{ state, kind, browse, showPanel, disconnect }}
                busy={blocked}
                syncAction={
                  paused
                    ? "Resume sync"
                    : cloud.working
                      ? "Pause sync"
                      : syncing.running
                        ? "Stop sync"
                        : "Sync"
                }
                changeSync={() =>
                  paused || cloud.working
                    ? void toggleVaultPause().catch((e) => warn(String(e)))
                    : syncing.running
                      ? stopSync()
                      : void sync(reload)
                }
              />
            </div>
            <AllowRest
              more={state.more}
              whole={barred}
              done={configure}
              warn={warn}
            />
            <div
              className="selPanes"
              hidden={barred}
              data-list-only={(listing && !groups) || undefined}
            >
              <PlaylistNav
                {...{
                  kind,
                  groups,
                  group,
                  page,
                  friend,
                  selected,
                  filter,
                  search,
                  searching,
                  browse,
                  open,
                  showPanel,
                }}
                catalog={catalog}
                openPlaylist={openPlaylist}
                busy={blocked}
                back={() => {
                  search("");
                  show(undefined);
                  select(undefined);
                  warn("");
                  result("");
                }}
              />
              {!listing && (
                <div className="selReview">{reviewPanel(state)}</div>
              )}
            </div>
            <SyncProgress moves={moves} act={act} batch={cloud.batch} />
            <PlaylistSave
              {...{
                preview,
                name,
                job,
                saved,
                existing,
                difference,
                confirming,
                stale,
                save,
                confirm,
              }}
              rename={(name) => {
                result("");
                confirm(false);
                rename(name);
              }}
            />
            {saved && (
              <div className="selLine">
                <span role="status" className="accent" data-id="selecta-saved">
                  {saved}
                </span>
                <span className="grow" />
                <button data-id="selecta-done" onClick={close}>
                  Done
                </button>
              </div>
            )}
          </>
        ) : state && !state.lab ? (
          <SelectaSignIn
            state={state}
            update={(next) => {
              arrive(next.configured);
              configure(next);
            }}
            warn={warn}
            problem={problem}
          />
        ) : state ? (
          <Empty icon="cloud" name="Offline in this test profile" />
        ) : problem ? (
          <Failed
            problem={problem}
            retry={() => {
              warn("");
              again((n) => n + 1);
            }}
          />
        ) : (
          <Empty state="busy" name="Opening Selecta Cloud…" />
        )}
        {problem && state?.configured && (
          <div className="selError" role="alert" data-id="selecta-error">
            <Icon name="warning" />
            {problem}
          </div>
        )}
      </section>
    </SelectaSurface>
  );
}
