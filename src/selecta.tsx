import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type { EntryPoint } from "./beatport";
import { send, type Library } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import {
  changes,
  connectionOrigin,
  downloads,
  findLocal,
  isName,
  localWrite,
  matchLocal,
  newName,
  readGroups,
  readPage,
  readPlaylist,
  SelectaError,
  type Group,
  type Groups,
  type Kind,
  type Local,
  type Page,
  type Preview,
  type Row,
} from "./selecta-data";
import "./selecta.css";

type Status = { configured: boolean; lab: boolean; vault: boolean };
type Job = "connect" | "disconnect" | "browse" | "match" | "save" | "download";
type Bookmark = { source: string; name: string; revision: number };
type Open = { preview: Preview; lists: Local[] };
const bookmarkKey = "selecta-desktop.service.last";
function remember(copy?: Bookmark) {
  try {
    if (copy) sessionStorage.setItem(bookmarkKey, JSON.stringify(copy));
    else sessionStorage.removeItem(bookmarkKey);
  } catch {
    /* An unavailable browser store cannot invalidate a local save. */
  }
}
function previous(): Bookmark | undefined {
  try {
    const last = JSON.parse(sessionStorage.getItem(bookmarkKey) || "null");
    if (
      last &&
      typeof last.name === "string" &&
      isName(last.name) &&
      typeof last.source === "string" &&
      /^[a-zA-Z0-9_:-]{1,240}$/.test(last.source) &&
      Number.isSafeInteger(last.revision)
    )
      return last;
  } catch {
    /* Only a shortcut to the last reviewed import. */
  }
}

const fallback = {
  connect:
    "Couldn’t connect. Check the address and use a key with playlists:read.",
  download:
    "Couldn’t verify every file. Completed copies are private. Refresh to check access and retry.",
  disconnect: "Couldn’t disconnect. Close the app to end the session.",
  browse:
    "Selecta couldn’t list your playlists. Check the connection and read permissions, then try again.",
  match:
    "Couldn’t check every track. Check your connection and access to Selecta, then refresh.",
  save: "Couldn’t save this order. Refresh to check your local copy and the latest Selecta playlist.",
};
const words = (count: number) => count + (count === 1 ? " track" : " tracks");
function status(row: Row, canDownload: boolean) {
  switch (row.reason) {
    case "missing":
      return canDownload ? "Available to download" : "Missing file";
    case "platform":
      return "Reference only";
    case "unavailable":
      return "Unavailable";
    case "unverified":
      return "Edit unknown";
    default:
      return row.beatportId ? "Linked Beatport file" : "Exact match";
  }
}
function Steps({
  rows,
  available,
  choose,
}: {
  rows: Row[];
  available: Set<string>;
  choose?: (row: Row) => void;
}) {
  return (
    <ol className="selTracks" aria-label="Playlist order" tabIndex={0}>
      {rows.map((row) => (
        <li
          key={row.entryId}
          data-match={
            row.fileSha && available.has(row.fileSha)
              ? "available"
              : (row.reason ?? "exact")
          }
        >
          <span className="selPosition">{row.position + 1}</span>
          <div>
            <b>{row.title || "Unavailable track"}</b>
            {row.artist && <small>{row.artist}</small>}
            {row.platformId && (
              <small>
                {row.service?.toLowerCase() === "beatport"
                  ? "Beatport"
                  : row.service?.toLowerCase() === "tidal"
                    ? "TIDAL"
                    : row.service || "Streaming service"}
              </small>
            )}
          </div>
          {row.beatportId && row.reason === "platform" ? (
            <button
              className="bare"
              disabled={!choose}
              data-id="selecta-beatport"
              onClick={() => choose?.(row)}
            >
              <Icon name="disc" size={14} />
              Find file…
            </button>
          ) : (
            <span className="selResult">
              {!row.reason && <Icon name="check" size={14} />}
              {status(row, !!row.fileSha && available.has(row.fileSha))}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function Selecta({
  close,
  reload,
  recording,
}: {
  close: () => void;
  reload: () => void;
  recording: (entry: EntryPoint, back: () => void) => ReactNode;
}) {
  const [linking, link] = useState<Row>();
  const [state, configure] = useState<Status>();
  const [job, busy] = useState<Job>();
  const [problem, warn] = useState("");
  const [page, setPage] = useState<Page>();
  const [kind, choose] = useState<Kind>();
  const [groups, listGroups] = useState<Groups>();
  const [group, selectGroup] = useState<Group>();
  const [filter, search] = useState("");
  const [selected, select] = useState<string>();
  const [view, show] = useState<Open>();
  const [progress, count] = useState("");
  const [waiting, queue] = useState(false);
  const [name, rename] = useState("");
  const [last, bookmark] = useState<Bookmark>();
  const [saved, result] = useState("");
  const [confirming, confirm] = useState(false);
  const [stale, markStale] = useState(false);
  const task = useRef<AbortController | null>(null);
  const origin = useRef<HTMLInputElement>(null),
    key = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let mounted = true;
    send<Status>("selecta", { op: "status" })
      .then((info) => {
        if (!mounted) return;
        configure(info);
        if (info.configured) bookmark(previous());
        else remember();
      })
      .catch(() => {
        if (mounted)
          warn(
            "Couldn’t check the Selecta connection. Close this window and try again.",
          );
      });
    return () => {
      mounted = false;
      task.current?.abort();
    };
  }, []);
  function run(mode: Job, fn: (s: AbortSignal) => Promise<void>) {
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
        warn(error instanceof SelectaError ? error.message : fallback[mode]);
        if (mode === "save" || mode === "download") markStale(true);
      })
      .finally(() => {
        if (task.current === current && !current.signal.aborted) {
          task.current = null;
          busy(undefined);
        }
      });
  }
  function stop() {
    task.current?.abort();
    task.current = null;
    busy(undefined);
    count("");
  }
  function connect(e: FormEvent) {
    e.preventDefault();
    if (!origin.current || !key.current || task.current) return;
    const field = key.current;
    let address: string;
    try {
      address = connectionOrigin(origin.current.value);
    } catch {
      field.value = "";
      warn("Enter the HTTPS address ending in .convex.site, with no path.");
      return;
    }
    if (!field.value.trim()) {
      field.value = "";
      warn("Enter a read-only member key from Selecta.");
      return;
    }
    remember();
    bookmark(undefined);
    run("connect", async (signal) => {
      const request = send<Status>("selecta", {
        op: "connect",
        origin: address,
        key: field.value.trim(),
      });
      field.value = "";
      const info = await request;
      signal.throwIfAborted();
      configure(info);
    });
  }
  function disconnect() {
    run("disconnect", async (signal) => {
      const info = await send<Status>("selecta", { op: "disconnect" });
      signal.throwIfAborted();
      remember();
      bookmark(undefined);
      show(undefined);
      setPage(undefined);
      listGroups(undefined);
      selectGroup(undefined);
      search("");
      choose(undefined);
      select(undefined);
      rename("");
      configure(info);
    });
  }
  function browse(tab: Kind, more = false, selectedGroup?: Group) {
    run("browse", async (signal) => {
      if (!more) {
        choose(tab);
        if (tab !== "groups") listGroups(undefined);
        selectGroup(selectedGroup);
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
        listGroups(readGroups(raw, more ? groups : undefined));
        return;
      }
      const raw = await send<unknown>("selecta", {
        op: selectedGroup ? "group" : "list",
        groupId: selectedGroup?.id,
        kind: tab,
        cursor: more ? page?.cursor : null,
      });
      signal.throwIfAborted();
      setPage(readPage(raw, more ? page : undefined));
    });
  }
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
    if (last?.source === source && last.revision > playlist.revision)
      throw new SelectaError(
        "Selecta returned an older version of your last import. Refresh once the service catches up.",
      );
    const lib = await send<Library>("library");
    signal.throwIfAborted();
    const preview = await matchLocal(
      playlist,
      lib.songs,
      (fileId) => send<unknown>("selecta", { op: "track", fileId }),
      signal,
      (n, total) => count(n + " / " + total),
      lib.catalog?.beatport?.pinned,
    );
    signal.throwIfAborted();
    const lists = (lib.catalog?.playlists ?? []).map(({ name, ids }) => ({
      name,
      ids,
    }));
    rename(
      prior ??
        (last?.source === source ? last.name : newName(lists, playlist.name)),
    );
    show({ preview, lists });
  }
  const preview = view?.preview;
  const existing = view && findLocal(view.lists, name);
  const difference = preview && existing && changes(existing, preview.ids);
  const pending = preview?.rows.filter((row) => row.reason) ?? [];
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
      const { id: source, revision } = preview.playlist;
      const checked = await send<unknown>("selecta", {
        op: "get",
        crateId: source,
      });
      signal.throwIfAborted();
      const input = localWrite(preview, checked, name, existing);
      const applied = await send<{ name: string; count: number }>(
        "selecta_apply",
        input,
      );
      reload();
      signal.throwIfAborted();
      const copy = { source, name: applied.name, revision };
      remember(copy);
      bookmark(copy);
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
  const visible = page?.rows.filter((row) =>
    row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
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
  return (
    <Pop close={close} title="Selecta online playlists">
      <section className="selecta">
        {state?.configured ? (
          <>
            <div className="selLine">
              <div className="joined">
                <button
                  data-id="selecta-owned"
                  aria-pressed={kind === "owned"}
                  disabled={!!job}
                  onClick={() => browse("owned")}
                >
                  <Icon name="playlist" />
                  My playlists
                </button>
                <button
                  data-id="selecta-shared"
                  aria-pressed={kind === "shared"}
                  disabled={!!job}
                  onClick={() => browse("shared")}
                >
                  <Icon name="people" />
                  Shared with me
                </button>
                <button
                  data-id="selecta-groups"
                  aria-pressed={kind === "groups"}
                  disabled={!!job}
                  onClick={() => browse("groups")}
                >
                  <Icon name="library" /> Groups
                </button>
              </div>
              <span className="grow" />
              {state.lab && <small>Test library · Offline</small>}
              <button
                className="bare"
                disabled={!!job}
                data-id="selecta-disconnect"
                onClick={disconnect}
              >
                Disconnect
              </button>
            </div>
            <div className="selPanes">
              <div className="selLists">
                {last && (
                  <button
                    className="selLast"
                    data-id="selecta-reopen"
                    disabled={!!job}
                    onClick={() => open(last.source)}
                  >
                    <Icon name="reset" />
                    <span>
                      <small>Last import</small>
                      <b>{last.name}</b>
                    </span>
                  </button>
                )}
                {kind === "groups" && !group && groups && (
                  <>
                    <div className="selPages">
                      {groups.rows.map((g, i) => (
                        <button
                          className="bare"
                          key={g.id}
                          disabled={!!job}
                          data-id={"selecta-group-" + i}
                          onClick={() => browse("groups", false, g)}
                        >
                          <span>{g.name}</span>
                          <small>{g.closed ? "Closed" : "›"}</small>
                        </button>
                      ))}
                      {!groups.rows.length && <p>No Groups to show.</p>}
                      {groups.cursor && (
                        <button
                          disabled={!!job}
                          onClick={() => browse("groups", true)}
                        >
                          Load more
                        </button>
                      )}
                    </div>
                  </>
                )}
                {group && (
                  <button
                    className="bare selLast"
                    disabled={!!job}
                    onClick={() => {
                      selectGroup(undefined);
                      setPage(undefined);
                      show(undefined);
                      select(undefined);
                      warn("");
                      result("");
                    }}
                  >
                    <span>
                      <small>‹ All Groups</small>
                      <b>{group.name}</b>
                    </span>
                  </button>
                )}
                {page && (
                  <>
                    <input
                      type="search"
                      aria-label="Filter loaded playlists"
                      data-id="selecta-search"
                      value={filter}
                      onChange={(e) => search(e.target.value)}
                      placeholder="Filter playlists"
                    />
                    <div className="selPages">
                      {visible?.map((item, i) => (
                        <button
                          className="bare"
                          data-id={"selecta-open-" + i}
                          aria-pressed={selected === item.id}
                          key={item.id}
                          disabled={!!job}
                          onClick={() => open(item.id)}
                        >
                          <span>{item.name}</span>
                          <small>{item.itemCount}</small>
                        </button>
                      ))}
                      {!visible?.length && (
                        <p>
                          {page.rows.length
                            ? "No matches on these pages."
                            : "No playlists on this page."}
                        </p>
                      )}
                      {page.cursor && kind && (
                        <button
                          className="bare selMore"
                          data-id="selecta-more"
                          onClick={() => browse(kind, true, group)}
                          disabled={!!job}
                        >
                          Load more
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
              <div className="selReview">
                {preview ? (
                  <>
                    <div className="selLine selTitle">
                      <h3>{preview.playlist.name}</h3>
                      <button
                        className="bare"
                        data-id="selecta-refresh"
                        disabled={!!job}
                        onClick={() => open(preview.playlist.id)}
                      >
                        <Icon name="reset" />
                        Refresh
                      </button>
                      <div className="selLine selFilters">
                        <button
                          data-id="selecta-all"
                          disabled={!!job}
                          aria-pressed={!waiting}
                          onClick={() => queue(false)}
                        >
                          All {preview.rows.length}
                        </button>
                        {!!pending.length && (
                          <button
                            data-id="selecta-waiting"
                            disabled={!!job}
                            aria-pressed={waiting}
                            onClick={() => queue(true)}
                          >
                            Unmatched {pending.length}
                          </button>
                        )}
                        <small className="sr" data-id="selecta-count">
                          {preview.ids.length} ready
                        </small>
                      </div>
                    </div>
                    {preview.rows.length ? (
                      <Steps
                        key={waiting ? "later" : "all"}
                        rows={waiting ? pending : preview.rows}
                        choose={job || stale ? undefined : link}
                        available={new Set(files.map((file) => file.fileSha))}
                      />
                    ) : (
                      <p>This playlist is empty.</p>
                    )}
                    {files.length > 0 ? (
                      <div className="selLine selDownload">
                        <small>
                          Downloads start private. Each edit is saved once, even
                          if it appears twice.
                        </small>
                        <span className="grow" />
                        {job === "download" ? (
                          <>
                            <b role="status">{progress}</b>
                            <button
                              onClick={() => {
                                stop();
                                markStale(true);
                              }}
                              data-id="selecta-stop"
                            >
                              Stop
                            </button>
                          </>
                        ) : (
                          <button
                            disabled={!!job || stale}
                            data-id="selecta-download"
                            onClick={download}
                          >
                            Download {files.length}{" "}
                            {files.length === 1 ? "file" : "files"} ·{" "}
                            {(
                              files.reduce(
                                (total, f) => total + f.sizeBytes,
                                0,
                              ) / 1048576
                            ).toFixed(1)}{" "}
                            MB
                          </button>
                        )}
                      </div>
                    ) : (
                      !!pending.length && (
                        <small>
                          {pending.some((row) => row.reason === "missing")
                            ? "Add missing files to your library, then refresh."
                            : "Only exact matches go into the local playlist."}
                        </small>
                      )
                    )}
                  </>
                ) : (
                  <div className="selEmpty">
                    {job === "match" || job === "browse" ? (
                      <>
                        <b role="status">
                          {job === "match"
                            ? "Checking local files…"
                            : "Getting playlists…"}{" "}
                          {progress}
                        </b>
                        <button onClick={stop} data-id="selecta-stop">
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <Icon name="playlist" size={30} />
                        <h3>Make a local copy</h3>
                        <p>
                          {kind === "groups" && !group
                            ? "Choose a Group to see its playlists."
                            : "Choose a playlist to check for exact matches in your library. Your changes stay in this app."}
                        </p>
                        {selected && (
                          <button
                            data-id="selecta-refresh"
                            onClick={() => open(selected)}
                            disabled={!!job}
                          >
                            <Icon name="reset" />
                            Refresh
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
            {preview && preview.ids.length > 0 && !saved && !confirming && (
              <div className="selSave">
                <label>
                  Local playlist name
                  <input
                    data-id="selecta-name"
                    value={name}
                    disabled={!!job}
                    autoComplete="off"
                    onChange={(e) => {
                      result("");
                      confirm(false);
                      rename(e.target.value);
                    }}
                  />
                </label>
                <button
                  className="primary"
                  disabled={
                    !!job ||
                    stale ||
                    !isName(name) ||
                    !preview.ids.length ||
                    difference?.same
                  }
                  data-id="selecta-save"
                  onClick={save}
                >
                  {job === "save"
                    ? "Checking…"
                    : difference?.same
                      ? "Up to date"
                      : existing
                        ? "Review replacement"
                        : "Save " + words(preview.ids.length)}
                </button>
              </div>
            )}
            {preview && !isName(name) && (
              <small>Enter a name with 1 to 120 characters.</small>
            )}
            {confirming && existing && difference && (
              <div className="selConfirm" role="status">
                <div>
                  <b>Replace “{existing.name}” on this computer?</b>
                  <p>
                    {difference.added || difference.removed
                      ? difference.added +
                        " added · " +
                        difference.removed +
                        " removed. "
                      : "The order will change. "}
                    Your audio files will stay on disk.
                  </p>
                </div>
                <button data-id="selecta-confirm" onClick={save}>
                  Replace
                </button>
                <button className="bare" onClick={() => confirm(false)}>
                  Cancel
                </button>
              </div>
            )}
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
          <form
            className="selConnect"
            autoComplete="off"
            noValidate
            onSubmit={connect}
            data-agent-secret
          >
            <p>
              Bring in personal, shared or Group playlists. You choose whether
              to keep available Group audio on this computer.
            </p>
            <label>
              Selecta address
              <input
                data-id="selecta-origin"
                ref={origin}
                type="url"
                spellCheck={false}
                autoComplete="off"
                required
                placeholder="https://your-deployment.convex.site"
                disabled={!!job}
              />
            </label>
            <label>
              Read-only member key
              <input
                data-id="selecta-key"
                ref={key}
                type="password"
                spellCheck={false}
                autoComplete="off"
                required
                disabled={!!job}
              />
            </label>
            <small>
              Choose <b>playlists:read</b> under Keys in Selecta. Add{" "}
              <b>library:read</b> for personal matches or <b>vault:read</b> for
              Group files. The key stays in memory until you disconnect or quit.
            </small>
            <div className="selLine">
              <button type="button" className="bare" onClick={close}>
                Cancel
              </button>
              <span className="grow" />
              <button
                className="primary"
                data-id="selecta-connect"
                disabled={!!job}
              >
                {job ? "Connecting…" : "Connect"}
              </button>
            </div>
          </form>
        ) : (
          !problem && (
            <p role="status">
              {state?.lab
                ? "Connections are disabled in this test profile."
                : "Checking connection…"}
            </p>
          )
        )}
        {problem && (
          <div className="selError" role="alert" data-id="selecta-error">
            <Icon name="warning" />
            {problem}
          </div>
        )}
      </section>
    </Pop>
  );
}
