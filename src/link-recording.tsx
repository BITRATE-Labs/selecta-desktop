import { BeatportAcquire } from "./beatport-account";
import { useBeatportActivity, quality } from "./beatport-activity";
import "./beatport.css";
import { useDeferredValue, useMemo, useState } from "react";
import { type Song, type Library, send, complain } from "./api";
import { Pop } from "./widgets";
import { providerReference } from "./deck-drop";
import { info, isReady, type EntryPoint } from "./beatport";
import { referenceRows, referenceMatches } from "./reference-matches";
import { resolveRow, selectedEpoch } from "./rekordbox";
import { SoundCloudPlayer } from "./soundcloud-player";

export function LinkRecording({
  song,
  lib,
  close,
  beatport,
}: {
  song: Song;
  lib: Library;
  close: () => void;
  beatport: (entry: EntryPoint) => void;
}) {
  const [rows] = useState(() => referenceRows(lib.catalog, song.id));
  const [chosen, choose] = useState(0);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const row = rows[chosen];
  const provider = providerReference(song.id);
  const matched = song.beatport && lib.beatport?.byId.get(song.beatport.id);
  const [query, search] = useState("");
  const text = useDeferredValue(query);
  const files = useMemo(
    () =>
      row
        ? referenceMatches(song, lib.songs, text).filter(
            (file) => text.trim() || file.song.id !== matched?.id,
          )
        : [],
    [song, lib.songs, text, row, matched?.id],
  );
  async function link(file?: Song) {
    if (!row || busy) return;
    wait(true);
    warn("");
    try {
      let local = file?.id;
      if (file?.nativeRow) {
        const epoch = selectedEpoch(lib, file.nativeRow);
        if (epoch == null)
          throw Error("Refresh the library and choose the track again.");
        local = (await resolveRow(file.nativeRow, epoch)).id;
      }
      const result = await send<{ id: string } | null>("reference_file", {
        id: song.id,
        key: row.key,
        index: row.index,
        local_id: local,
      });
      if (result) {
        close();
        complain(
          "Linked in " + row.name + " · Double-click the track to load it.",
        );
      }
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Pop
      title={provider + " link"}
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="playlistReview linkRecording">
        <strong>
          {song.title} · {song.artist}
        </strong>
        {provider === "SoundCloud" && <SoundCloudPlayer song={song} />}
        {provider === "SoundCloud" && (
          <p>Link a local file to play this track on a deck.</p>
        )}
        {provider === "Beatport" &&
          song.beatport &&
          (matched && isReady(matched) && row ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() => void link(matched)}
            >
              Link {matched.title} · {matched.artist}
            </button>
          ) : (
            <BeatportReference
              id={song.beatport.id}
              disabled={busy}
              details={() =>
                beatport({ track: song.beatport!.id, item: info(song) })
              }
            />
          ))}
        {rows.length > 1 ? (
          <label>
            Replace this row
            <select
              disabled={busy}
              value={chosen}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {rows.map((r, i) => (
                <option key={i} value={i}>
                  {r.name} · #{r.index + 1}
                </option>
              ))}
            </select>
          </label>
        ) : row ? (
          <span>
            {row.name} · #{row.index + 1}
          </span>
        ) : (
          <p>Copy this track to an editable playlist to link a file.</p>
        )}
        {row && (
          <>
            <label>
              {query
                ? "Search local tracks"
                : files.length
                  ? "Possible local matches"
                  : "Find a local track"}
              <input
                type="search"
                placeholder="Title, artist or filename"
                value={query}
                disabled={busy}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            {!!files.length && (
              <div className="referenceMatches">
                {files.map(({ song: file, reason }) => (
                  <button
                    key={file.id}
                    disabled={busy || query !== text}
                    onClick={() => void link(file)}
                    data-hint={file.path}
                  >
                    <span>
                      <strong>
                        {file.title} · {file.artist}
                      </strong>
                      <small>
                        {reason !== "Search" && reason + " · "}
                        {file.path}
                      </small>
                    </span>
                    <span>Link</span>
                  </button>
                ))}
              </div>
            )}
            {text.trim() && !files.length && (
              <p>No local matches. Choose a file from disk instead.</p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="bad">
            {error}
          </p>
        )}
        <div className="line">
          {provider === "SoundCloud" ? (
            <button
              disabled={busy}
              onClick={() =>
                void send("soundcloud_search", { id: song.id }).catch((e) =>
                  warn(String(e)),
                )
              }
            >
              Search SoundCloud
            </button>
          ) : null}
          <span className="grow" />
          <button
            disabled={busy || !row}
            className={provider === "Beatport" ? undefined : "primary"}
            onClick={() => void link()}
          >
            {busy ? "Linking…" : "Choose local file…"}
          </button>
        </div>
      </div>
    </Pop>
  );
}

function BeatportReference({
  id,
  disabled,
  details,
}: {
  id: string;
  disabled: boolean;
  details: () => void;
}) {
  const { activity, work, busy, update, warn, download, message, error } =
    useBeatportActivity();
  const issue = activity?.task.errors.find((e) => e.id === id)?.message;
  const queued = activity?.waiting.includes(id);
  const current = activity?.task.current === id;
  return (
    <div className="bpAcquire">
      {activity ? (
        <BeatportAcquire
          id={id}
          activity={activity}
          busy={busy || disabled}
          work={work}
          download={(ids) => download(ids, quality())}
          ready={update}
          warn={warn}
        />
      ) : (
        !error && <span role="status">Checking Beatport…</span>
      )}
      {message && !current && queued && <span role="status">{message}</span>}
      {(error || issue) && (
        <span role="alert" className="bad">
          {error || issue}
        </span>
      )}
      {(error ||
        issue ||
        queued ||
        current ||
        (activity && !activity.account.configured)) && (
        <button className="bare" disabled={busy || disabled} onClick={details}>
          Beatport details
        </button>
      )}
    </div>
  );
}
