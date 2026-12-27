import { memo } from "react";
import { setSetting } from "./settings-store";
import { on } from "./flags";
import { Icon, type Glyph } from "./icons";
import { Pop } from "./widgets";
import { callBP, isReady, localHint, type Activity } from "./beatport";
import { BeatportLists } from "./beatport-lists";
import { BeatportPreferences, Downloads } from "./beatport-account";
import { MusicFolders } from "./music-folders";
import {
  useBeatportBrowser,
  isLink,
  isNumber,
  type BeatportBrowser,
  type BeatportProps,
} from "./beatport-browser";
import { type Filter, type Tab } from "./beatport-results";
import {
  OnlinePlaylists,
  TrackShelf,
  isUnread,
  canDownload,
} from "./beatport-shelf";
import "./beatport.css";

type Props = { browser: BeatportBrowser };

const nav: [Tab, Glyph, string][] = [
  ["local", "library", "Library"],
  ["search", "search", "Catalog"],
  ["lists", "playlist", "Playlists"],
  ["queue", "update", "Downloads"],
  ["account", "settings", "Settings"],
];

function queueSummary(activity?: Activity) {
  const task = activity?.task;
  return task && task.active
    ? task.complete + task.skipped + task.errors.length + " / " + task.total
    : activity?.waiting.length
      ? "Paused"
      : undefined;
}

function Heading({ browser: { account, viewSettings } }: Props) {
  return (
    <div className="bpHeading">
      <Icon name="disc" size={25} />
      <h2>Beatport</h2>
      <div />
      {account?.lab && <small>Offline test</small>}
      {account && (
        <button className="bare" data-id="bp-account" onClick={viewSettings}>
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
  );
}

function Navigation({
  browser: {
    tab,
    selectTab,
    jobs: { busy, activity },
  },
}: Props) {
  const summary = queueSummary(activity);
  // The Catalog needs a signed-in account.
  const tabs = nav.filter(([id]) => id !== "search" || on("beatport_signin"));

  return (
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
  );
}

function SignIn({ browser: { tab, account, viewSettings } }: Props) {
  return (
    <div className="bpEmpty">
      <Icon name={tab === "lists" ? "playlist" : "search"} size={32} />
      <h3>{tab === "lists" ? "Your Beatport playlists" : "Search Beatport"}</h3>
      <button className="primary" data-id="bp-sign" onClick={viewSettings}>
        {account?.configured ? "Sign in" : "Connection settings"}
      </button>
    </div>
  );
}

function PlaylistNote({ browser }: Props) {
  const { tab, activeSource } = browser;
  const unread = isUnread(browser);
  return (
    <>
      {tab === "local" &&
        !unread &&
        (activeSource?.note || activeSource?.warning) && (
          <small
            className={"bpGroupNote" + (activeSource.warning ? " bpWarn" : "")}
          >
            {[activeSource.note, activeSource.warning]
              .filter(Boolean)
              .join(" · ")}
          </small>
        )}
    </>
  );
}

function RemoveButton({
  browser: { tab, account, activeSource, saved, ask },
}: Props) {
  return (
    <>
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
    </>
  );
}

function PlaylistActions({ browser }: Props) {
  const {
    tab,
    current,
    activeSource,
    account,
    jobs: { busy },
    save,
    selectTab,
    openLists,
  } = browser;
  return (
    <div className="bpGroup">
      <button
        aria-label="Back to playlists"
        data-id="bp-back-to-lists"
        className="bare"
        disabled={busy}
        onClick={() => (tab === "local" ? selectTab("lists") : openLists())}
      >
        <Icon name="arrow" reverse />
      </button>
      <h3>{current?.name ?? activeSource?.name}</h3>

      <PlaylistNote browser={browser} />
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

      <RemoveButton browser={browser} />
    </div>
  );
}

function LibraryFilter({ browser }: Props) {
  const {
    library: { q, filter, findReference, changeQuery, changeFilter },
    results: { local, tracks },
    jobs: { pending },
    props: { lib, linkedFailed },
    sync,
    activeSource,
    tab,
  } = browser;
  const hint =
    tab === "local" && !activeSource && tracks.length > 0
      ? localHint(lib, {
          linkedFailed,
          ready: q.trim() || sync?.running ? undefined : local.counts,
        })
      : undefined;

  return (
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
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            const text = q.trim();
            if (isLink(text) || isNumber(text)) {
              e.preventDefault();
              findReference(text);
            }
          }}
          onChange={(e) => changeQuery(e.target.value)}
          aria-label="Search Beatport library"
          placeholder="Title, artist, ID or link"
        />
      </label>
      {(Object.keys(local.counts) as Filter[])
        .filter(
          (f) => f !== "Possible copies" || local.counts[f] || filter === f,
        )
        .map((f) => (
          <button
            key={f}
            className="bare"
            aria-pressed={filter === f}
            data-id={"bp-filter-" + f}
            onClick={() => changeFilter(f)}
          >
            {f}
            <small>{local.counts[f].toLocaleString()}</small>
          </button>
        ))}
      {hint && (
        <p className="bpHint" data-id="bp-local-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

function CatalogSearch({
  browser: {
    search: { term, search, runSearch },
    jobs: { busy },
  },
}: Props) {
  return (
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
  );
}

function Browse({ browser }: Props) {
  const { tab, current, activeSource, account } = browser;
  const offline =
    tab !== "local" && tab !== "account" && tab !== "queue" && !account?.signed;

  if (offline) return <SignIn browser={browser} />;
  return (
    <>
      {((activeSource && tab === "local") || current) && (
        <PlaylistActions browser={browser} />
      )}
      {tab === "local" && <LibraryFilter browser={browser} />}
      {tab === "search" && <CatalogSearch browser={browser} />}
      {tab === "lists" && !current ? (
        <OnlinePlaylists browser={browser} />
      ) : (
        <TrackShelf browser={browser} />
      )}
    </>
  );
}

function Playlists({ browser }: Props) {
  const {
    props: { lib },
    jobs: { activity, work, busy, update },
    account,
    choose,
    go,
    openLists,
    viewSettings,
  } = browser;
  return (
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
  );
}

function showPlaylists({
  tab,
  current,
  account,
  search: { playlists },
}: BeatportBrowser) {
  return tab === "lists" && !current && (!playlists || !account?.signed);
}

function Content({ browser }: Props) {
  const {
    folders,
    showFolders,
    matchFolder,
    tab,
    format,
    purchaseStatus,
    connected,
    locate,
    props: { lib, checking },
    jobs: { activity, busy, warn, work, update },
  } = browser;
  const task = activity?.task;
  if (folders)
    return (
      <MusicFolders
        back={() => showFolders(false)}
        once={matchFolder}
        disabled={busy || task?.active}
      />
    );
  if (activity && tab === "account")
    return (
      <BeatportPreferences
        purchaseStatus={purchaseStatus}
        activity={activity}
        quality={format}
        qualityChange={(q) => setSetting("beatport.quality", q)}
        work={work}
        update={update}
        connected={connected}
        warn={warn}
        busy={busy}
      />
    );
  if (activity && tab === "queue")
    return (
      <Downloads
        activity={activity}
        work={work}
        update={update}
        quality={format}
        library={lib.beatport}
        busy={busy || checking}
        locate={locate}
      />
    );
  if (checking)
    return (
      <div className="bpEmpty" role="status" data-id="bp-indexing">
        <Icon name="library" size={32} />
        <h3>Checking your library</h3>
      </div>
    );
  if (showPlaylists(browser)) return <Playlists browser={browser} />;
  return <Browse browser={browser} />;
}

function scanLabel(scan: NonNullable<Activity["scan"]>) {
  if (scan.cancel) return "Stopping…";
  if (!scan.total) return "Finding audio files…";
  return (
    "Checking files · " +
    scan.completed.toLocaleString() +
    " / " +
    scan.total.toLocaleString()
  );
}

function statusText({
  tab,
  jobs: { activity, busy, error, message },
  props: { lib },
}: BeatportBrowser) {
  if (activity?.scan) return scanLabel(activity.scan);
  if (busy) return "Working…";
  if (error || message) return error || message;
  const task = activity?.task;
  if (task?.active) return task.title || "Downloading…";
  const failed =
    tab !== "queue" &&
    task?.errors.some((e) => !isReady(lib.beatport?.byId.get(e.id)));
  return failed ? "Downloads failed. See Downloads." : "";
}

function Message({ browser }: Props) {
  const {
    props: { initial, close },
    jobs: { activity, error, update, warn },
    tab,
    go,
  } = browser;
  const scan = activity?.scan;
  const summary = queueSummary(activity);
  return (
    <div className="bpMessage" role="status">
      <span className={error ? "bpWarn" : ""}>{statusText(browser)}</span>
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
  );
}

function Confirmation({ browser }: Props) {
  const {
    jobs: { busy, download, work },
    results: { missing },
    format,
    confirm,
    ask,
    saved,
    choose,
    ready,
    go,
  } = browser;
  if (confirm === "download" && canDownload(browser))
    return (
      <div className="bpConfirm">
        Download {missing.length.toLocaleString()} missing{" "}
        {missing.length === 1 ? "file" : "files"}?
        <button className="bare" onClick={() => ask(undefined)}>
          Cancel
        </button>
        <button
          className="primary"
          data-id="bp-batch-yes"
          disabled={busy}
          onClick={() => {
            ask(undefined);
            download(missing, format);
          }}
        >
          Download
        </button>
      </div>
    );
  if (confirm === "forget" && saved)
    return (
      <div className="bpConfirm">
        Remove this saved playlist?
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
    );
  return <Message browser={browser} />;
}

export const Beatport = memo(function Beatport(props: BeatportProps) {
  const browser = useBeatportBrowser(props);
  return (
    <Pop
      title="Beatport"
      close={props.close}
      heading={<Heading browser={browser} />}
    >
      <div className="bpStudio">
        <Navigation browser={browser} />
        <Content browser={browser} />
        <Confirmation browser={browser} />
      </div>
    </Pop>
  );
});
