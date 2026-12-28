import { CheckRelease } from "./check-release";
import { Findings, useFindings } from "./enrichment";
import { createContext, useState } from "react";
import type { Song } from "./api";
import { displayKey, keyPairs } from "./music";
import { Pop } from "./widgets";
import { binsFor } from "./waves";
import { exactId } from "./rekordbox";
import { cleanupMetadata, creditGaps } from "./metadata-cleanup";
import { suggestStyles } from "./track-styles";
import { trackEnergy } from "./track-energy";
import { TrackTagsButton } from "./track-tag-editor";
import { saveTags, type LocalTags } from "./local-tags";
import { cues } from "./markers";
import { gridHint } from "./room-cues";
import { audioFormat, shownTitle } from "./track-columns";
import "./tag-review.css";

export const OpenTags = createContext<((tracks: Song[]) => void) | null>(null);
export type TagSource = {
  originals: Map<string, Song>;
  copies?: (id: string) => Song[] | undefined;
  bindings?: Record<string, { id: string }>;
  saved: (tags: Map<string, LocalTags>) => void;
};
type ReviewProps = TagSource & {
  tracks: Song[];
  close: () => void;
  warning?: string;
};
export function TagReview({
  tracks,
  warning,
  copies,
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
      dismissal="explicit"
      title={tracks.length === 1 ? "Edit track info" : "Review track info"}
      close={close}
    >
      {warning && <p role="alert">{warning}</p>}
      <TrackForm
        key={song.id}
        copies={copies}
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
type FormProps = {
  song: Song;
  copies?: TagSource["copies"];
  bindings?: ReviewProps["bindings"];
  original?: Song;
  saved: ReviewProps["saved"];
  next: () => void;
  count?: number;
  index?: number;
};
function TrackForm(props: FormProps) {
  return useTrackInfo(props).form();
}
export function useTrackInfo({
  copies,
  bindings,
  song,
  original,
  saved,
  next,
  count = 1,
  index = 0,
}: FormProps) {
  const finding = useFindings(original);
  const baseGenre = String(
    finding?.fields.Genre?.value ?? original?.meta?.Genre ?? "",
  );
  const baseEnergy = Number(
    finding?.fields.energy?.value ?? original?.energy ?? 0,
  );
  const modelTitle = finding?.fields.title?.value;
  const modelArtist = finding?.fields.artist?.value;
  const [suggestion] = useState(() => cleanupMetadata(song));
  const [styles] = useState(() => suggestStyles(song));
  const gaps = creditGaps(song);
  const proposedTitle =
    (gaps.title && typeof modelTitle === "string" && modelTitle) ||
    suggestion.title ||
    song.title;
  const proposedArtist =
    (gaps.artist && typeof modelArtist === "string" && modelArtist) ||
    suggestion.artist ||
    song.artist;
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
  // Analysis can update the key, genre or energy while the grid tab is
  // open. Treat only changes to this draft as edits.
  const [initial] = useState(() => ({
    title: song.title,
    artist: song.artist,
    genre: song.meta?.Genre ?? "",
    key: displayKey(song.key || ""),
    energy: song.energy ?? 0,
  }));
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
      report(result ? "" : "No estimate");
    } catch {
      report("No waveform");
    } finally {
      wait(false);
    }
  }
  const valid =
    !!available &&
    !!title.trim() &&
    (!original.artist || !!artist.trim()) &&
    (!original.meta?.Genre || !!genre.trim());
  const dirty =
    title !== initial.title ||
    artist !== initial.artist ||
    genre !== initial.genre ||
    key !== initial.key ||
    energy !== initial.energy;
  function reset() {
    setTitle(initial.title);
    setArtist(initial.artist);
    setGenre(initial.genre);
    setKey(initial.key);
    setEnergy(initial.energy);
    report("");
  }
  function persist(clear = false) {
    if (!available) throw Error("Track changed. Reopen it from the library.");
    const patch: LocalTags = {};
    const nextKey = key === initial.key ? displayKey(song.key || "") : key;
    const nextTitle = (title === initial.title ? song.title : title).trim();
    const nextArtist = (
      artist === initial.artist ? song.artist : artist
    ).trim();
    const nextGenre = (
      genre === initial.genre ? (song.meta?.Genre ?? "") : genre
    ).trim();
    const nextEnergy = energy === initial.energy ? song.energy : energy;
    if (
      /^(?:[1-9]|1[0-2])[AB]$/.test(nextKey) &&
      nextKey !== displayKey(original.key || "")
    )
      patch.key = nextKey;
    if (nextTitle !== original.title) patch.title = nextTitle;
    if (nextArtist !== original.artist) patch.artist = nextArtist;
    if (nextGenre !== baseGenre) patch.genre = nextGenre;
    if (nextEnergy && nextEnergy !== baseEnergy) patch.energy = nextEnergy;
    saved(
      saveTags(localStorage, original, clear ? undefined : patch, bindings),
    );
  }
  function save(clear = false) {
    try {
      persist(clear);
      next();
    } catch {
      fail("Couldn’t save tags.");
    }
  }
  const changed =
    song.key !== original?.key ||
    song.title !== original?.title ||
    song.artist !== original?.artist ||
    (song.meta?.Genre ?? "") !== baseGenre ||
    (song.energy ?? 0) !== baseEnergy;
  const form = (editor?: {
    submit: () => void;
    busy: boolean;
    error: string;
    gridDirty: boolean;
  }) => (
    <form
      className="tagReview"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && valid && !editor?.busy) {
          if (editor) editor.submit();
          else save();
        }
      }}
    >
      {!editor && (
        <div className="tagSource">
          <small>
            {count > 1 ? index + 1 + " of " + count + " · " : ""}Current info
          </small>
          <strong>
            {[song.artist, song.title].filter(Boolean).join(" / ")}
          </strong>
          {song.meta?.Genre}
        </div>
      )}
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
          name="title"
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
          name="artist"
          maxLength={1024}
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
        />
      </label>
      <label>
        Genres
        <input
          name="genre"
          maxLength={1024}
          placeholder="House; Techno"
          value={genre}
          onChange={(e) => setGenre(e.target.value)}
        />
      </label>
      {single && (
        <div className="tagEnergy">
          <label>
            Key
            <select
              name="key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            >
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
      <TrackTagsButton song={song} />
      {single && song.vaultFile && <CheckRelease song={song} />}
      <small role="status">{message}</small>
      {single && copies && (
        <CompareCopies id={song.id} tracks={copies(song.id)} />
      )}
      {(!available || failure || editor?.error) && (
        <span role="alert">
          {failure ||
            editor?.error ||
            "Track changed. Reopen it from the library."}
        </span>
      )}
      <div className="tagActions">
        {changed && (
          <button
            type="button"
            className="bare"
            disabled={!available || busy || editor?.busy}
            onClick={() => {
              if (!editor || !original) return save(true);
              setTitle(original.title);
              setArtist(original.artist);
              setGenre(baseGenre);
              setEnergy(baseEnergy);
              setKey(displayKey(original.key || ""));
            }}
          >
            {finding ? "Clear manual edits" : "Restore original"}
          </button>
        )}
        <span className="grow" />
        <button type="button" onClick={next} disabled={editor?.busy}>
          {count > 1 ? "Skip" : "Cancel"}
        </button>
        <button
          className="primary"
          disabled={busy || !valid || editor?.busy}
          type="submit"
        >
          {editor?.gridDirty
            ? "Save info & grid"
            : index + 1 < count
              ? "Save & next"
              : single
                ? "Save changes"
                : "Save tags"}
        </button>
      </div>
    </form>
  );
  return { form, persist, dirty, reset, valid, busy, available };
}

function CompareCopies({ id, tracks }: { id: string; tracks?: Song[] }) {
  if (!tracks?.length) return null;
  return (
    <details className="compareCopies">
      <summary>Compare {tracks.length} copies · BPM and cues</summary>
      <ul>
        {tracks.map((t) => {
          const count = cues(t).length;
          return (
            <li key={t.id} aria-current={id === t.id ? "true" : undefined}>
              <div>
                <strong>
                  {id === t.id && "Editing · "}
                  {shownTitle(t)}
                </strong>
                <small>{t.unavailable || t.path || t.from?.name}</small>
              </div>
              <span>{audioFormat(t).label}</span>
              <span data-hint={gridHint(t, t.onGrid ?? t.has_grid)}>
                {t.tagged ? t.marks.bpm + " BPM" : "Unknown BPM"}
              </span>
              <span>
                {count} {count === 1 ? "cue" : "cues"}
              </span>
            </li>
          );
        })}
      </ul>
      <small>
        Each file keeps its own edits. Find alternate files in Other copies.
      </small>
    </details>
  );
}
