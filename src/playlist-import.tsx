import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { complain, send } from "./api";
import type { PlaylistReview } from "./explorer";
import { Pop } from "./widgets";
import { SoundCloudPlayer } from "./soundcloud-player";

type SetInfo = { id: string; name: string; count: number | null };

export function PlaylistSource({
  close,
  preview,
}: {
  close: () => void;
  preview: (review: PlaylistReview) => void;
}) {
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
      title="Import playlist"
      close={() => {
        dismissed.current = true;
        close();
      }}
    >
      <div className="playlistReview">
        <button
          className="primary"
          disabled={!!busy}
          onClick={() => void load("Choosing a file…", () => pick())}
        >
          Choose a Selecta, XML, M3U or M3U8 file
        </button>
        <strong>SoundCloud</strong>
        <p>
          Import the track list in order. Link local audio to play these tracks
          on a deck.
        </p>
        <div className="line">
          <button
            disabled={!!busy}
            onClick={() => void load("Loading playlists…", () => browse(false))}
          >
            {sets ? "Refresh playlists" : "My playlists"}
          </button>
          <button
            disabled={!!busy}
            data-agent-secret
            onClick={() =>
              void load("Finish sign-in in your browser…", () => browse(true))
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
                    void load("Checking tracks…", () => pick({ id: set.id }))
                  }
                >
                  <strong>{set.name}</strong>
                  <span>{set.count}</span>
                </button>
              ))}
            </div>
          ) : (
            <p>No playlists on this account.</p>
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
      close={() => {
        if (!busy) close();
      }}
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
        <div className="line">
          <b>{list.local} local</b> · {list.references} provider{" "}
          {list.references === 1 ? "reference" : "references"}
          {list.missing > 0 && (
            <span className="bad"> · {list.missing} unresolved</span>
          )}
        </div>
        {review.package && (
          <p>
            {review.package.files} bundled files · {review.package.analysis}{" "}
            tracks with analysis.
            {review.package.offline > 0 &&
              " " +
                review.package.offline +
                " tracks need local audio. Add the same files to your library to reconnect them."}{" "}
            Existing edits on this computer take priority.
          </p>
        )}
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
        {list.references > 0 && (
          <p>
            Link local audio to play references on a deck.
            {review.tracks &&
              " Listen in the SoundCloud player where available."}
          </p>
        )}
        {list.missing > 0 ? (
          <p role="alert">
            Check the file paths and add missing music folders to Selecta, then
            reopen this file. Unsupported links also count as unresolved.
          </p>
        ) : !list.local && !list.references && !review.package?.offline ? (
          <p>This playlist is empty.</p>
        ) : (
          <p>
            Tracks in this private playlist stay out of automatic room sharing.
            An identical private playlist opens as it is.
          </p>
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
