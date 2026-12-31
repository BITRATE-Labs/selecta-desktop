import { Empty } from "./empty";
import { type Song, HZ, clock } from "./api";
import { recoveryDeck } from "./deck-drop";
import { displayKey, keyHint, tempo } from "./music";
import { Icon } from "./icons";
import { Recording } from "./beatport-recording";
import { isReady, needsReview, fileLabel, unreadId } from "./beatport";
import { syncLine } from "./beatport-account";
import { nextPage, previousPage } from "./beatport-view";
import type { BeatportBrowser } from "./beatport-browser";

type Props = { browser: BeatportBrowser };

function Pager({ browser, localPage }: Props & { localPage: boolean }) {
  const {
    visible: { start, shown, here },
    results: { rows },
    search: { remote, catalog, playlists, loadPage },
    jobs: { busy },
    turn,
    select,
  } = browser;
  const pageNumber = localPage ? (start ? 2 : 1) : (remote?.page ?? 1);
  const more = localPage
    ? start + shown.length < rows.length
    : !!(catalog ?? playlists)?.more;
  const set = (direction: number) => {
    if (localPage && here) {
      turn((direction > 0 ? nextPage : previousPage)(here, rows));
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

export function OnlinePlaylists({ browser }: Props) {
  const {
    selectTab,
    search: { loadPage, playlists },
    jobs: { busy },
  } = browser;
  return (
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
      {!playlists?.rows.length &&
        (busy ? (
          <Empty state="busy" name="Loading playlists…" />
        ) : (
          <Empty icon="playlist" name="No playlists" />
        ))}
      <Pager browser={browser} localPage={false} />
    </div>
  );
}

function FileStatus({ match, possible }: { match?: Song; possible: boolean }) {
  return (
    <span
      className={
        isReady(match)
          ? "bpGreen"
          : needsReview(match) || possible
            ? "bpWarn"
            : ""
      }
    >
      {possible
        ? "Possible"
        : (isReady(match) && match?.meta?.BeatportQuality) || fileLabel(match)}
    </span>
  );
}

function TrackRows({ browser }: Props) {
  const {
    visible: { shown, rowArea, keys, marked },
    props: { lib, checking, initial, nextDeck, onLoad, camelot },
    jobs: { busy },
    results: { possible },
    search: { remote },
    tab,
    page,
    select,
    focusRow,
    ask,
  } = browser;
  return (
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
        key={tab + page.view + "/" + (remote?.page ?? 0)}
      >
        {shown.map((t, i) => {
          const match = lib.beatport?.byId.get(t.id);
          return (
            <button
              className="bare bpGrid"
              key={keys[i]}
              data-bp-track={t.id}
              onDoubleClick={() => {
                if (
                  !busy &&
                  !checking &&
                  recoveryDeck(initial, t.id, nextDeck) !== undefined &&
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
              <span>{t.seconds ? clock(t.seconds * HZ) : ""}</span>

              <FileStatus match={match} possible={possible.has(t.id)} />
            </button>
          );
        })}
      </div>
    </>
  );
}

export function isUnread({
  tab,
  results: { tracks },
  activeSource,
}: BeatportBrowser) {
  return tab === "local" && !tracks.length && !!unreadId(activeSource);
}

function noTracksLabel(
  browser: BeatportBrowser,
  unread: boolean,
  failed: boolean,
) {
  const {
    tab,
    sync,
    search: { catalog },
    results: { tracks },
  } = browser;
  if (unread) {
    if (failed) return "Couldn’t read this playlist";
    return sync?.running ? "Reading this playlist…" : "Not read yet";
  }
  if (tab === "local" && !tracks.length && sync?.running)
    return "Reading playlists…";
  return tab === "search" && !catalog ? "Search Beatport" : "No tracks";
}

function EmptyTracks({ browser }: Props) {
  const {
    tab,
    sync,
    activeSource,
    results: { tracks },
    showFolders,
    library: { reset },
    jobs: { activity, busy },
  } = browser;
  const task = activity?.task;
  const unread = isUnread(browser);
  const problem = sync?.problems.find((p) => p.name === activeSource?.name);

  return (
    <Empty
      icon={tab === "search" ? "search" : "disc"}
      state={
        unread && problem
          ? "failed"
          : tab === "local" && !tracks.length && sync?.running && "busy"
      }
      name={noTracksLabel(browser, unread, !!problem)}
      note={unread && problem?.message}
    >
      {unread ? null : tab === "local" && !tracks.length ? (
        <button
          disabled={busy || task?.active}
          className="primary"
          data-id="bp-music-folders"
          onClick={() => showFolders(true)}
        >
          <Icon name="folder" />
          Music folders…
        </button>
      ) : tab === "local" ? (
        <button onClick={reset}>Clear filters</button>
      ) : null}
    </Empty>
  );
}

export function canDownload({
  account,
  tab,
  activeSource,
  results: { missing },
}: BeatportBrowser) {
  return (
    !!account?.signed &&
    tab === "local" &&
    (missing.length > 1 || (!!activeSource && missing.length > 0))
  );
}

function readingStatus({ props: { lib }, sync, account }: BeatportBrowser) {
  const waitingLists = lib.beatport?.lists.filter((l) => l.unread).length ?? 0;
  return sync
    ? syncLine(sync)
    : waitingLists && account && !account.signed
      ? waitingLists.toLocaleString() +
        (waitingLists === 1 ? " playlist" : " playlists") +
        " not read · Sign in to continue"
      : undefined;
}

function Footer({ browser }: Props) {
  const {
    tab,
    results: { tracks, missing },
    jobs: { activity, busy },
    showFolders,
    ask,
  } = browser;
  const reading = readingStatus(browser);
  const task = activity?.task;
  const canBatch = canDownload(browser);
  return (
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
      {tab === "local" && reading && (
        <span className="bpReading" role="status" data-id="bp-reading">
          {reading}
        </span>
      )}
      <Pager browser={browser} localPage={tab === "local"} />
      {canBatch && (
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
  );
}

export function TrackShelf({ browser }: Props) {
  const {
    props: { onLoad, initial, nextDeck, inRoom, lib, camelot },
    visible: { selected, shown },
    results: { optionsFor },
    jobs: { activity, work, busy, download, warn },
    ready,
    select,
    format,
  } = browser;
  return (
    <div className="bpSplit">
      <div className="bpShelf">
        {shown.length ? (
          <TrackRows browser={browser} />
        ) : (
          <EmptyTracks browser={browser} />
        )}
        <Footer browser={browser} />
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
          use={() => select(selected.id)}
          lib={lib}
          activity={activity}
          work={work}
          busy={busy}
          camelot={camelot}
          download={(ids) => download(ids, format)}
          ready={ready}
          warn={warn}
        />
      )}
    </div>
  );
}
