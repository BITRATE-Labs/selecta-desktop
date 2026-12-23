import { useMemo, useState } from "react";
import { Icon } from "./icons";
import { clock, HZ, letter, type Song, type Side, type Library } from "./api";
import { keyHint, displayKey, tempo } from "./music";
import { sourceEpoch } from "./rekordbox";
import {
  callBP,
  fileLabel,
  isReady,
  needsReview,
  type Proposal,
  type SourceTrack,
  type Activity,
} from "./beatport";
import { BeatportSignIn, type Work } from "./beatport-account";
import { FilePreview } from "./beatport-preview";
import {
  reviewWarning,
  type localOptions,
  type Suggestion,
} from "./beatport-matches";
export function attributes(t: SourceTrack, camelot: boolean) {
  return (
    <div className="bpStats">
      {t.bpm > 0 && <span>{tempo(t.bpm)} BPM</span>}
      {t.key && (
        <span {...keyHint(t.key, camelot)}>{displayKey(t.key, camelot)}</span>
      )}
      {t.seconds > 0 && <span>{clock(t.seconds * HZ)}</span>}
    </div>
  );
}
function CopyName({ path }: { path: string }) {
  const file = path.split(/[\\/]/).pop() || path;
  return (
    <details className="bpFile">
      <summary>
        <Icon name="folder" size={14} />
        <span>{file}</span>
      </summary>
      <code>{path}</code>
    </details>
  );
}
export function Recording({
  track,
  optionsFor,
  forPlaylist,
  onLoad,
  nextDeck,
  inRoom,
  lib,
  activity,
  work,
  busy,
  camelot,
  download,
  ready,
  warn,
}: {
  track: SourceTrack;
  optionsFor: ReturnType<typeof localOptions>;
  forPlaylist: boolean;
  onLoad?: (song: Song) => void;
  nextDeck?: Side;
  inRoom: boolean;
  lib: Library;
  activity: Activity;
  work: Work;
  busy: boolean;
  camelot: boolean;
  download: (ids: string[]) => void;
  ready: () => Promise<void>;
  warn: (error: string) => void;
}) {
  const id = track.id,
    local = lib.beatport?.byId.get(id);
  const linked = isReady(local);
  const shelf = lib.catalog?.beatport;
  const match =
    shelf?.pinned[id] === undefined ? shelf?.automatic?.[id] : undefined;
  const reason = local?.id === match?.edit ? match?.reason : undefined;
  const timing =
    reason === "audio" ? Math.round(((match?.offset ?? 0) * 1000) / HZ) : 0;
  const [candidate, choose] = useState<Proposal | undefined>();
  const [editing, edit] = useState(false);
  const [unlink, askUnlink] = useState(false);
  const [text, find] = useState("");
  const show = !linked || editing;
  const choices = useMemo(
    () => (show ? optionsFor(track, local?.id) : []),
    [show, track, local?.id, optionsFor],
  );
  const possible = !linked && !needsReview(local) && choices.length > 0;
  const files = useMemo<(Partial<Suggestion> & { song: Song })[]>(() => {
    if (!show) return [];
    const needle = text.toLowerCase().trim();
    if (!needle) return choices.slice(0, 6);
    return lib.songs
      .filter(
        (row) =>
          row.id !== local?.id &&
          !row.unavailable &&
          !row.remote &&
          row.path &&
          (row.title + " " + row.artist + " " + row.path.split(/[\\/]/).pop())
            .toLowerCase()
            .includes(needle),
      )
      .slice(0, 6)
      .map((song) => ({ song }));
  }, [lib.songs, local?.id, choices, text, show]);
  const propose = (song?: Song) =>
    work(async () => {
      const result = await callBP<Proposal | null>("preview", {
        track: id,
        key: song?.id,
        ...(song?.id.startsWith("rb:") ? { epoch: sourceEpoch() } : {}),
      });
      if (result) choose(result);
    });
  const commit = (op: string) =>
    work(async () => {
      await callBP(op, { track: id, ticket: candidate?.ticket });
      choose(undefined);
      askUnlink(false);
      edit(false);
      find("");
      await ready();
    });
  const seconds = Number(candidate?.duration) || 0;
  const conflict = candidate && reviewWarning(track, candidate);
  return (
    <aside className="bpDetail" data-id="bp-detail">
      <div className="bpDetailTop">
        <span
          className={
            "bpBadge " +
            (linked ? "ready" : needsReview(local) || possible ? "review" : "")
          }
        >
          <Icon
            name={
              linked
                ? "check"
                : needsReview(local) || possible
                  ? "warning"
                  : "update"
            }
            size={14}
          />
          {possible ? "Possible copy" : fileLabel(local)}
        </span>
        <button
          className="bare bpExternal"
          aria-label="Open track on Beatport"
          onClick={() =>
            work(() => callBP("open", { page: "store", track: id }))
          }
        >
          #{id}
          <Icon name="outbound" size={12} />
        </button>
      </div>
      <h3>{track.title || "Beatport #" + track.id}</h3>
      <span className="bpPerformer">{track.artist}</span>
      {attributes(track, camelot)}
      <hr />
      {candidate ? (
        <>
          <h4>Use this recording?</h4>
          <article className="bpCandidate" data-id="bp-proposal">
            <b>{candidate.title}</b>
            <small>{candidate.artist}</small>
            <small>
              {candidate.kind}
              {seconds ? " · " + clock(seconds * HZ) : ""}
            </small>
            <CopyName path={candidate.path} />
            <FilePreview key={candidate.ticket} file={candidate} track={id} />
          </article>
          {conflict ? (
            <p className="bpWarn">
              {conflict} Check the edit before linking it.
            </p>
          ) : (
            <p>
              The next load will use this file. Anything already on a deck will
              stay put.
            </p>
          )}
          <button
            className="primary"
            data-id="bp-link"
            disabled={busy}
            onClick={() => commit("link")}
          >
            <Icon name="link" />
            {conflict ? "Use this edit" : "Link local file"}
          </button>
          <button
            className="bare"
            data-id="bp-back"
            disabled={busy}
            onClick={() => choose(undefined)}
          >
            Back
          </button>
        </>
      ) : unlink ? (
        <>
          <h4>Unlink this recording?</h4>
          <p>
            Your file, cues and saved sets stay on this computer. Beatport will
            wait for you to choose a copy.
          </p>
          <button
            data-id="bp-unlink-yes"
            disabled={busy}
            onClick={() => commit("unlink")}
          >
            Unlink file
          </button>
          <button className="bare" onClick={() => askUnlink(false)}>
            Cancel
          </button>
        </>
      ) : linked && !editing ? (
        <>
          <h4>Local recording</h4>
          <CopyName path={local!.path} />
          <small>
            {local?.meta?.BeatportQuality || local?.meta?.Kind}
            {local?.privateTrack || local?.privateList ? " · Private" : ""}
          </small>
          <p data-bp-match={reason}>
            {reason === "audio"
              ? "The recordings match throughout. This is the preferred local copy."
              : reason === "isrc"
                ? "The recording code, track details and length match."
                : reason === "details"
                  ? "Matched by artist, title, mix and length. You can choose a different file."
                  : local?.beatport?.state === "matched"
                    ? "The catalog number, track details and length match."
                    : "This file will play when you load the track."}
            {timing !== 0 &&
              ` The music starts ${Math.abs(timing)} ms ${timing > 0 ? "later" : "earlier"} in this copy. Imported cues follow the music.`}
            {reason &&
              match?.other_edits &&
              " A different edit was kept separate."}
          </p>
          {onLoad && local && (
            <button
              className="primary"
              data-id="bp-load"
              disabled={busy || nextDeck === undefined}
              onClick={() => onLoad(local)}
            >
              <Icon name="disc" />
              {nextDeck === undefined
                ? "No free deck"
                : inRoom && (local.privateTrack || local.privateList)
                  ? "Share with room and load…"
                  : "Load on Deck " + letter(nextDeck)}
            </button>
          )}
          {forPlaylist && !lib.catalog?.beatport?.pinned[id] && (
            <button
              className="primary"
              disabled={busy}
              data-id="bp-choose-linked"
              onClick={() => propose(local)}
            >
              <Icon name="link" />
              Use this copy for Selecta
            </button>
          )}
          <button
            data-id="bp-change"
            disabled={busy}
            onClick={() => edit(true)}
          >
            <Icon name="swap" />
            Choose another file
          </button>
          {lib.catalog?.beatport?.pinned[id] && (
            <button
              className="bare"
              data-id="bp-unpin"
              disabled={busy}
              onClick={() => commit("auto")}
            >
              Use automatic matching
            </button>
          )}
          <button
            className="bare"
            data-id="bp-unlink"
            onClick={() => askUnlink(true)}
          >
            Unlink
          </button>
        </>
      ) : (
        <>
          {needsReview(local) && (
            <p className="bpWarn">
              {local?.beatport?.state === "review"
                ? "Check the edit before linking a file."
                : local?.unavailable}
            </p>
          )}
          {!editing &&
            local?.beatport?.state !== "separate" &&
            local?.beatport?.state !== "offline" && (
              <div className="bpAcquire">
                <strong>
                  {possible
                    ? "Check the local matches below"
                    : "No local file linked"}
                </strong>
                {activity.account.signed ? (
                  <button
                    className="primary"
                    data-id="bp-download"
                    disabled={
                      busy ||
                      activity.task.cancelling ||
                      activity.task.current === id ||
                      activity.waiting.includes(id)
                    }
                    onClick={() => download([id])}
                  >
                    <Icon name="update" />
                    {activity.task.current === id
                      ? "Downloading…"
                      : activity.waiting.includes(id)
                        ? "Queued"
                        : "Download track"}
                  </button>
                ) : (
                  <BeatportSignIn
                    inline
                    account={activity.account}
                    busy={busy}
                    work={work}
                    update={ready}
                    warn={warn}
                  />
                )}
              </div>
            )}
          <h4>
            {editing
              ? "Replace the linked file"
              : possible
                ? "Compare local files"
                : "Find a local copy"}
          </h4>
          <input
            aria-label="Search local files"
            placeholder="Search local files"
            value={text}
            onChange={(e) => find(e.target.value)}
          />
          {files.length > 0 && (
            <div className="bpOptions">
              {files.map(({ song, reason, other }) => (
                <button
                  key={song.id}
                  className="bare"
                  data-id="bp-option"
                  aria-label={
                    "Check " +
                    song.title +
                    " by " +
                    song.artist +
                    " in " +
                    song.path
                  }
                  disabled={busy}
                  onClick={() => propose(song)}
                >
                  <b>{song.title}</b>
                  {reason && possible && (
                    <small className={other ? "bpWarn" : "bpReason"}>
                      {reason === "Track details"
                        ? "Title, artist and length match"
                        : reason + " matches"}
                      {other && <span>{" · ID #" + other}</span>}
                    </small>
                  )}
                  <small>
                    {song.artist}
                    {song.meta?.TotalTime
                      ? " · " + clock(Number(song.meta.TotalTime) * HZ)
                      : ""}{" "}
                    · {song.meta?.Kind}
                  </small>
                  <small>
                    {song.path.split(/[\\/]/).slice(-2).join(" / ")}
                  </small>
                </button>
              ))}
            </div>
          )}
          <button data-id="bp-locate" disabled={busy} onClick={() => propose()}>
            <Icon name="folder" />
            Choose a file…
          </button>
          {editing ? (
            <button className="bare" onClick={() => edit(false)}>
              Cancel
            </button>
          ) : (
            <>
              {local?.beatport?.state === "separate" && (
                <button
                  data-id="bp-auto"
                  className="bare"
                  disabled={busy}
                  onClick={() => commit("auto")}
                >
                  Try automatic matching
                </button>
              )}
              <hr />
              {local?.beatport?.state === "separate" ? null : local?.beatport
                  ?.state === "offline" ? (
                <button
                  data-id="bp-unlink"
                  disabled={busy}
                  onClick={() => askUnlink(true)}
                >
                  Unlink offline file
                </button>
              ) : null}
              <button
                className="bare"
                data-id="bp-purchases"
                onClick={() =>
                  work(() => callBP("open", { page: "downloads" }))
                }
              >
                My purchases
                <Icon name="outbound" size={13} />
              </button>
            </>
          )}
        </>
      )}
    </aside>
  );
}
