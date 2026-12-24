import { Findings, useFindings } from "./enrichment";
import { createContext, useState } from "react";
import type { Song } from "./api";
import { displayKey, keyPairs } from "./music";
import { Pop } from "./widgets";
import { binsFor } from "./waves";
import { exactId } from "./rekordbox";
import { cleanupMetadata } from "./metadata-cleanup";
import { suggestStyles } from "./track-styles";
import { trackEnergy } from "./track-energy";
import { saveTags, type LocalTags } from "./local-tags";
import "./tag-review.css";

export const OpenTags = createContext<((tracks: Song[]) => void) | null>(null);
type ReviewProps = {
  tracks: Song[];
  originals: Map<string, Song>;
  bindings?: Record<string, { id: string }>;
  close: () => void;
  saved: (tags: Map<string, LocalTags>) => void;
};
export function TagReview({
  tracks,
  originals,
  bindings,
  close,
  saved,
}: ReviewProps) {
  const [index, select] = useState(0);
  const song = tracks[index];
  const next = () => (index + 1 < tracks.length ? select(index + 1) : close());
  return (
    <Pop
      title={tracks.length === 1 ? "Edit track info" : "Review tags"}
      close={close}
    >
      <TrackForm
        key={song.id}
        song={song}
        original={originals.get(bindings?.[song.id]?.id ?? song.id)}
        bindings={bindings}
        saved={saved}
        next={next}
        count={tracks.length}
        index={index}
      />
    </Pop>
  );
}
function TrackForm({
  bindings,
  song,
  original,
  saved,
  next,
  count,
  index,
}: {
  song: Song;
  bindings: ReviewProps["bindings"];
  original?: Song;
  saved: ReviewProps["saved"];
  next: () => void;
  count: number;
  index: number;
}) {
  const finding = useFindings(original);
  const baseGenre = finding?.fields.Genre?.value ?? original?.meta?.Genre ?? "";
  const baseEnergy = finding?.fields.energy?.value ?? original?.energy ?? 0;
  const modelTitle = finding?.fields.title?.value;
  const modelArtist = finding?.fields.artist?.value;
  const [suggestion] = useState(() => cleanupMetadata(song));
  const [styles] = useState(() => suggestStyles(song));
  const proposedTitle =
    suggestion.title ?? (song.title || String(modelTitle ?? ""));
  const proposedArtist =
    suggestion.artist ?? (song.artist || String(modelArtist ?? ""));
  const proposedGenre = [song.meta?.Genre, ...styles]
    .filter(Boolean)
    .join("; ");
  const single = count === 1;
  const [title, setTitle] = useState(single ? song.title : proposedTitle);
  const [artist, setArtist] = useState(single ? song.artist : proposedArtist);
  const [genre, setGenre] = useState(
    single ? (song.meta?.Genre ?? "") : proposedGenre,
  );
  const [key, setKey] = useState(displayKey(song.key || ""));
  const pair = keyPairs.find((p) => p.split("/").includes(key))?.split("/");
  const other = pair?.find((k) => k !== key);
  const validKey = /^(?:[1-9]|1[0-2])[AB]$/.test(key);
  const [energy, setEnergy] = useState(song.energy ?? 0);
  const [busy, wait] = useState(false);
  const [message, report] = useState("");
  const [failure, fail] = useState("");
  const available =
    original &&
    !original.remote &&
    (!song.nativeRow || song.path === original.path);
  async function analyze() {
    wait(true);
    try {
      const result = trackEnergy(song, await binsFor(await exactId(song.id)));
      if (result) setEnergy(result.level);
      report(result?.reason ?? "Too little signal to estimate energy.");
    } catch {
      report("Waveform unavailable. You can rate energy manually.");
    } finally {
      wait(false);
    }
  }
  function save(reset = false) {
    if (!available) return;
    try {
      const patch: LocalTags = {};
      if (validKey && key !== displayKey(original.key || "")) patch.key = key;
      if (title.trim() !== original.title) patch.title = title.trim();
      if (artist.trim() !== original.artist) patch.artist = artist.trim();
      if (genre.trim() !== baseGenre) patch.genre = genre.trim();
      if (energy && energy !== baseEnergy) patch.energy = energy;
      saved(
        saveTags(localStorage, original, reset ? undefined : patch, bindings),
      );
      next();
    } catch {
      fail(
        "Could not save tags on this device. Your original tags are unchanged.",
      );
    }
  }
  const changed =
    song.key !== original?.key ||
    song.title !== original?.title ||
    song.artist !== original?.artist ||
    (song.meta?.Genre ?? "") !== baseGenre ||
    (song.energy ?? 0) !== baseEnergy;
  return (
    <form
      className="tagReview"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) save();
      }}
    >
      <div className="tagSource">
        <small>
          {count > 1 ? index + 1 + " of " + count + " · " : ""}Current tags
        </small>
        <strong>{[song.artist, song.title].filter(Boolean).join(" / ")}</strong>
        {song.meta?.Genre}
      </div>
      {finding && Object.keys(finding.fields).length > 0 && (
        <Findings row={finding} />
      )}
      {single &&
        (proposedTitle !== song.title ||
          proposedArtist !== song.artist ||
          proposedGenre !== (song.meta?.Genre ?? "")) && (
          <button
            type="button"
            onClick={() => {
              if (title === song.title) setTitle(proposedTitle);
              if (artist === song.artist) setArtist(proposedArtist);
              if (genre === (song.meta?.Genre ?? "")) setGenre(proposedGenre);
            }}
          >
            Apply tag suggestions
          </button>
        )}
      {suggestion.reasons.length > 0 && (
        <span>{suggestion.reasons.join(" · ")}</span>
      )}
      <label>
        Title
        <input
          autoFocus={single}
          required
          maxLength={1024}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        Artist
        <input
          maxLength={1024}
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
        />
      </label>
      <label>
        Genres
        <input
          maxLength={1024}
          placeholder="Separate tags with semicolons"
          value={genre}
          onChange={(e) => setGenre(e.target.value)}
        />
      </label>
      {styles.length > 0 && <span>From track tags · {styles.join(", ")}</span>}
      {single && (
        <div className="tagEnergy">
          <label>
            Key
            <select value={key} onChange={(e) => setKey(e.target.value)}>
              {!validKey && <option value={key}>{key || "Unknown"}</option>}
              {keyPairs
                .flatMap((p) => p.split("/"))
                .map((k) => (
                  <option key={k} value={k}>
                    {k} · {displayKey(k, false)}
                  </option>
                ))}
            </select>
          </label>
          {other && (
            <button type="button" onClick={() => setKey(other)}>
              Switch to {other} · {displayKey(other, false)}
            </button>
          )}
        </div>
      )}
      <div className="tagEnergy">
        <label>
          Energy
          <select
            disabled={busy}
            value={energy}
            onChange={(e) => {
              setEnergy(Number(e.target.value));
              report("");
            }}
          >
            <option value={0}>Unrated</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option value={n} key={n}>
                {n} / 5
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !!song.unavailable || !available}
          onClick={analyze}
        >
          {busy ? "Analyzing…" : "Analyze waveform"}
        </button>
      </div>
      <small role="status">{message}</small>
      {(!available || failure) && (
        <span role="alert">
          {failure || "Track changed. Reopen it from the library."}
        </span>
      )}
      <small>
        Saved in Selecta on this device. Music files stay untouched.
      </small>
      <div className="tagActions">
        {changed && (
          <button
            type="button"
            className="bare"
            disabled={!available}
            onClick={() => save(true)}
          >
            {finding ? "Clear manual edits" : "Restore original"}
          </button>
        )}
        <span className="grow" />
        <button type="button" onClick={next}>
          {count > 1 ? "Skip" : "Cancel"}
        </button>
        <button
          className="primary"
          disabled={
            busy ||
            !available ||
            !title.trim() ||
            (!!original.artist && !artist.trim()) ||
            (!!original.meta?.Genre && !genre.trim())
          }
          type="submit"
        >
          {index + 1 < count
            ? "Save & next"
            : single
              ? "Save changes"
              : "Save tags"}
        </button>
      </div>
    </form>
  );
}
