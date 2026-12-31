import { useMemo, useRef, useState } from "react";
import { Empty } from "./empty";
import { send, type Library } from "./api";
import { browserMusic } from "./browser-music";
import { exactId } from "./rekordbox";
import {
  playlistLookup,
  playlistRequest,
  type Choice,
  type Pick,
} from "./spotify-matches";
import {
  readPlaylistExports,
  type ExportedPlaylist,
} from "./spotify-playlists";

type ImportProps = {
  lib: Library;
  imported: (key: string) => void;
  busy: boolean;
  run: (action: string, work: () => Promise<void>) => Promise<void>;
};
const batch = 40;

export function PlaylistFiles({ open, run, busy }: PickProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <strong>TIDAL and Spotify</strong>
      <p>
        Match a playlist CSV or Spotify Playlist.json to recordings in your
        library.
      </p>
      <input
        hidden
        type="file"
        ref={input}
        accept=".json,.csv"
        multiple
        aria-label="Playlist export files"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length)
            void run("Reading playlists…", async () =>
              open(await readPlaylistExports(files)),
            );
        }}
      />
      <button
        className={browserMusic.selectaFiles ? "primary" : undefined}
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        Choose playlist export…
      </button>
    </>
  );
}
type PickProps = {
  open: (lists: ExportedPlaylist[]) => void;
  busy: boolean;
  run: ImportProps["run"];
};

export function ReviewPlaylists({
  lists,
  back,
  ...props
}: ImportProps & { lists: ExportedPlaylist[]; back: () => void }) {
  const [query, search] = useState("");
  const [list, select] = useState<ExportedPlaylist | undefined>(
    lists.length === 1 ? lists[0] : undefined,
  );
  const [page, go] = useState(0);
  // Keep the copy choices fixed through library refreshes during the review.
  const [lib] = useState(props.lib);
  const lookup = useMemo(() => playlistLookup(lib), [lib]);
  const shown = lists.filter((l) =>
    l.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (list)
    return (
      <Review
        {...props}
        lookup={lookup}
        list={list}
        back={() => (lists.length === 1 ? back() : select(undefined))}
      />
    );
  return (
    <>
      <input
        type="search"
        placeholder="Find a playlist"
        aria-label="Find a playlist"
        value={query}
        onChange={(e) => {
          search(e.target.value);
          go(0);
        }}
      />
      <div
        className="referenceMatches"
        role="group"
        aria-label="Review playlists"
      >
        {shown.slice(page, page + batch).map((l, i) => (
          <button key={page + i} onClick={() => select(l)}>
            <strong>{l.name}</strong>
            <span>{l.tracks.length}</span>
          </button>
        ))}
        {!shown.length && <Empty small icon="search" name="No matches" />}
      </div>
      <Pages {...{ page, go }} count={shown.length} />
      <button onClick={back}>Choose other files</button>
    </>
  );
}

function Pages({
  page,
  go,
  count,
}: {
  page: number;
  go: (n: number) => void;
  count: number;
}) {
  if (count <= batch) return null;
  return (
    <div className="line">
      <button disabled={!page} onClick={() => go(page - batch)}>
        Previous
      </button>
      <span className="grow">
        {page + 1} to {Math.min(page + batch, count)} of {count}
      </span>
      <button disabled={page + batch >= count} onClick={() => go(page + batch)}>
        Next
      </button>
    </div>
  );
}
function option(p: Pick) {
  const s = p.song;
  if (p.reason === "Beatport")
    return "Beatport #" + s.beatport?.id + " · link only";
  const detail = s.path.split(/[\\/]/).pop() || s.id.slice(0, 8);
  return p.reason + " · " + detail;
}
function Review({
  lookup,
  list,
  back,
  busy,
  run,
  imported,
}: ImportProps & {
  lookup: ReturnType<typeof playlistLookup>;
  list: ExportedPlaylist;
  back: () => void;
}) {
  const [name, edit] = useState(list.name.slice(0, 120));
  const [page, go] = useState(0);
  const [rows, change] = useState(() => list.tracks.map(lookup));
  const [locked, lock] = useState(false);
  const totals = useMemo(() => {
    let files = 0,
      suggestions = 0;
    for (const row of rows) {
      if (row.selected && row.selected.reason !== "Beatport") files++;
      if (suggestion(row)) suggestions++;
    }
    return { files, suggestions };
  }, [rows]);
  function suggestion(row: Choice) {
    if (row.selected) return;
    const local = row.picks.filter((p) => p.reason !== "Beatport");
    if (local.length === 1) return local[0];
  }
  function pick(at: number, index: number) {
    change((previous) =>
      previous.map((r, i) =>
        i === at ? { ...r, selected: r.picks[index] } : r,
      ),
    );
  }
  function save() {
    void run("Creating playlist…", async () => {
      const request = await playlistRequest(name, rows, exactId, locked);
      const { created } = await send<{ created: string }>("playlist", request);
      imported(created);
    });
  }
  return (
    <>
      <label>
        Playlist name
        <input
          value={name}
          onChange={(e) => edit(e.target.value)}
          maxLength={120}
          disabled={busy}
        />
      </label>
      <div className="line">
        <strong>{totals.files} matched</strong>
        <span>· {rows.length - totals.files} waiting for audio</span>
        {list.skipped > 0 && <span>· {list.skipped} skipped</span>}
      </div>
      {totals.suggestions > 0 && (
        <button
          disabled={busy}
          onClick={() =>
            change(
              rows.map((r) => ({
                ...r,
                selected: r.selected ?? suggestion(r),
              })),
            )
          }
        >
          Use {totals.suggestions}{" "}
          {totals.suggestions === 1 ? "match" : "matches"} by artist and title
        </button>
      )}
      <ol
        start={page + 1}
        className="spotifyChoices"
        aria-label="Recordings to import"
      >
        {rows.slice(page, page + batch).map(({ row, picks, selected }, i) => (
          <li key={i + page}>
            <div>
              <span
                data-hint={[row.title, row.artist].filter(Boolean).join(" · ")}
              >
                <strong>{row.title}</strong>
                <small>{row.artist}</small>
              </span>
              {picks.length ? (
                <select
                  aria-label={"Recording for " + row.title}
                  disabled={busy}
                  value={selected ? picks.indexOf(selected) : -1}
                  onChange={(e) => pick(i + page, Number(e.target.value))}
                >
                  <option value={-1}>Keep reference</option>
                  {picks.map((p, j) => (
                    <option key={p.song.id} value={j}>
                      {option(p)}
                    </option>
                  ))}
                </select>
              ) : (
                <small>Keep reference</small>
              )}
            </div>
          </li>
        ))}
      </ol>
      <Pages {...{ page, go }} count={rows.length} />
      {rows.length === 0 ? (
        <Empty icon="playlist" name="No tracks" />
      ) : (
        <p>
          Tracks without a match stay in the playlist until you link a
          recording.
        </p>
      )}
      {!browserMusic.selectaFiles && (
        <label className="spotifyPrivate">
          <input
            type="checkbox"
            checked={locked}
            onChange={(e) => lock(e.target.checked)}
            disabled={busy}
          />
          Keep this playlist and its tracks private
        </label>
      )}
      <div className="line">
        <button disabled={busy} onClick={back}>
          Back
        </button>
        <span className="grow" />
        <button
          disabled={busy || !rows.length || !name.trim()}
          onClick={save}
          className="primary"
        >
          Create playlist
        </button>
      </div>
    </>
  );
}
