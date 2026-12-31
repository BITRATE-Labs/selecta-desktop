import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Empty } from "./empty";
import { browserMusic } from "./browser-music";
import { PlaylistFiles, ReviewPlaylists } from "./spotify-import";
import type { ExportedPlaylist } from "./spotify-playlists";
import { complain, send, type Library } from "./api";
import type { PlaylistReview } from "./explorer";
import { Pop } from "./widgets";
import { SoundCloudPlayer } from "./soundcloud-player";

type SetInfo = { id: string; name: string; count: number | null };

export function PlaylistSource({
  lib,
  imported,
  close,
  preview,
}: {
  close: () => void;
  preview: (review: PlaylistReview) => void;
  lib: Library;
  imported: (key: string) => void;
}) {
  const [files, open] = useState<ExportedPlaylist[]>();
  const [sets, show] = useState<SetInfo[]>();
  const [link, edit] = useState("");
  const [busy, wait] = useState("");
  const [error, warn] = useState("");
  const dismissed = useRef(false);
  async function load(action: string, run: () => Promise<void>) {
    wait(action);
    warn("");
    try {
      await run();
    } catch (err) {
      warn(String(err));
    } finally {
      wait("");
    }
  }
  async function browse(signIn: boolean) {
    if (signIn) {
      show(undefined);
      await send("soundcloud_connect");
    }
    if (!dismissed.current) show(await send<SetInfo[]>("soundcloud_playlists"));
  }
  async function pick(params?: { link: string } | { id: string }) {
    const list = params
      ? await send<PlaylistReview>("soundcloud_playlists", params)
      : await send<PlaylistReview | null>("playlist_pick");
    if (list && !dismissed.current) preview(list);
  }
  return createPortal(
    <Pop
      title={files ? "Review playlists" : "Import playlist"}
      dismissal={busy === "Creating playlist…" ? "locked" : "any"}
      close={() => {
        dismissed.current = true;
        close();
      }}
    >
      <div
        className={files ? "playlistReview spotifyReview" : "playlistReview"}
      >
        {files ? (
          <ReviewPlaylists
            lists={files}
            back={() => {
              open(undefined);
              warn("");
            }}
            lib={lib}
            busy={!!busy}
            run={load}
            imported={(key) => {
              imported(key);
              close();
            }}
          />
        ) : (
          <>
            <PlaylistFiles run={load} open={open} busy={!!busy} />
            {!browserMusic.selectaFiles && (
              <>
                <strong>Other playlist files</strong>
                <button
                  className="primary"
                  disabled={!!busy}
                  onClick={() => void load("Choosing a file…", () => pick())}
                >
                  Choose file…
                </button>
                <strong>SoundCloud</strong>
                <div className="line">
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      void load("Loading playlists…", () => browse(false))
                    }
                  >
                    {sets ? "Refresh playlists" : "My playlists"}
                  </button>
                  <button
                    disabled={!!busy}
                    data-agent-secret
                    onClick={() =>
                      void load("Finish sign-in in your browser…", () =>
                        browse(true),
                      )
                    }
                  >
                    Connect with SoundCloud
                  </button>
                </div>
                {sets &&
                  (sets.length ? (
                    <div
                      className="referenceMatches"
                      aria-label="My SoundCloud playlists"
                      role="group"
                    >
                      {sets.map((set) => (
                        <button
                          key={set.id}
                          disabled={!!busy}
                          onClick={() =>
                            void load("Checking tracks…", () =>
                              pick({ id: set.id }),
                            )
                          }
                        >
                          <strong>{set.name}</strong>
                          <span>{set.count}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <Empty small icon="playlist" name="No playlists" />
                  ))}
                <form
                  className="line"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!busy && link.trim())
                      void load("Checking tracks…", () => pick({ link }));
                  }}
                >
                  <input
                    className="grow"
                    aria-label="Public SoundCloud playlist link"
                    placeholder="Public SoundCloud playlist link"
                    disabled={!!busy}
                    value={link}
                    maxLength={2048}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <button disabled={!!busy || !link.trim()}>Review</button>
                </form>
                <SoundCloudPlayer key={link} playlist={link} />
              </>
            )}
          </>
        )}
        {busy && <span role="status">{busy}</span>}
        {error && (
          <span className="bad" role="alert">
            {error}
          </span>
        )}
      </div>
    </Pop>,
    document.body,
  );
}

function importCounts(
  list: PlaylistReview["lists"][number],
  pkg: PlaylistReview["package"],
) {
  return (
    <>
      <div className="line">
        <b>{list.local} local</b> · {list.references} provider{" "}
        {list.references === 1 ? "reference" : "references"}
        {list.missing > 0 && (
          <span className="bad"> · {list.missing} unresolved</span>
        )}
      </div>
      {pkg && (
        <p>
          {pkg.files} files · {pkg.analysis} with analysis
          {pkg.offline > 0 && " · " + pkg.offline + " without audio"}
        </p>
      )}
    </>
  );
}

export function PlaylistImport({
  review,
  close,
  imported,
}: {
  review: PlaylistReview;
  close: () => void;
  imported: (key: string) => void;
}) {
  const [index, choose] = useState(0);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const list = review.lists[index];
  async function apply() {
    wait(true);
    try {
      const result = await send<{
        key: string;
        name: string;
        existing: boolean;
      }>("playlist_accept", { ticket: review.ticket, index });
      imported(result.key);
      close();
      complain(
        (result.existing ? "Already imported · " : "Imported · ") + result.name,
      );
    } catch (err) {
      warn(String(err));
      wait(false);
    }
  }
  return createPortal(
    <Pop
      title="Import playlist"
      close={close}
      dismissal={busy ? "locked" : "any"}
    >
      <div className="playlistReview">
        {review.lists.length > 1 ? (
          <label>
            Playlist
            <select
              aria-label="Playlist to import"
              value={index}
              disabled={busy}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {review.lists.map((l, i) => (
                <option key={i} value={i}>
                  {i + 1}. {[...l.folder, l.name].join(" / ")}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <strong>{list.name}</strong>
        )}
        {importCounts(list, review.package)}
        {review.tracks && (
          <ol className="soundcloudTracks" aria-label="Tracks in playlist">
            {review.tracks.map((track, i) => (
              <li key={i}>
                <strong>{track.title || "Untitled"}</strong>
                {track.artist && <span> · {track.artist}</span>}
                {track.access === "preview" && <small> · Preview only</small>}
                {track.access === "blocked" && <small> · Blocked</small>}
              </li>
            ))}
          </ol>
        )}
        {list.missing > 0 ? (
          <p role="alert">
            Add the missing music folders, then open this file again.
          </p>
        ) : !list.local && !list.references && !review.package?.offline ? (
          <Empty icon="playlist" name="No tracks" />
        ) : (
          <p>Private</p>
        )}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        <div className="line">
          <button disabled={busy} onClick={close}>
            Cancel
          </button>
          <span className="grow" />
          <button
            className="primary"
            disabled={
              busy ||
              !!error ||
              !!list.missing ||
              !list.name.trim() ||
              !(list.local + list.references + (review.package?.offline ?? 0))
            }
            onClick={() => void apply()}
          >
            {busy ? "Importing…" : "Import privately"}
          </button>
        </div>
      </div>
    </Pop>,
    document.body,
  );
}
