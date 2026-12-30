import { TrackSources } from "./track-sources";
import { chooseListing, savedChoice } from "./beatport-choice";
import { localStorage } from "./window-storage.ts";
import { Findings, useFindings } from "./enrichment";
import { createContext, useState } from "react";
import type { Song } from "./api";
import { displayKey, djPlays, keyHint, keyPairs } from "./music";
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
import { creditOf } from "./display-credits";
import { splitMixTitle } from "./track-lineage";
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
export function TrackDetails({
  edit,
}: {
  edit: ReturnType<typeof useTrackInfo>;
}) {
  const { fields, change } = edit;
  return (
    <div className="editorMeta" role="group" aria-label="Track details">
      {(["title", "artist", "key"] as const).map((id) => (
        <label key={id}>
          <small>{id[0].toUpperCase() + id.slice(1)}</small>
          <input
            name={id}
            form="editor-form"
            readOnly={!edit.available}
            {...(id === "key" ? keyHint(fields.key) : {})}
            aria-invalid={id === "key" && edit.keyError ? true : undefined}
            value={fields[id]}
            placeholder={id === "title" ? "Untitled" : "Unknown"}
            required={id === "title"}
            maxLength={180}
            onChange={(e) => change(id, e.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

type Finding = ReturnType<typeof useFindings>;
type GridEditor = {
  submit: () => void;
  busy: boolean;
  error: string;
  gridDirty: boolean;
};

function tagValues(song: Song) {
  return {
    title: song.title,
    artist: song.artist,
    genre: song.meta?.Genre ?? "",
    key: displayKey(song.key || ""),
    energy: song.energy ?? 0,
  };
}
type TagValues = ReturnType<typeof tagValues>;
function tagDefaults(original: Song | undefined, finding: Finding) {
  const baseGenre = String(
    finding?.fields.Genre?.value ?? original?.meta?.Genre ?? "",
  );
  const baseEnergy = Number(
    finding?.fields.energy?.value ?? original?.energy ?? 0,
  );
  return { baseGenre, baseEnergy };
}

function useSuggestedTags(song: Song, finding: Finding) {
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
  return { suggestion, proposedTitle, proposedArtist, proposedGenre };
}

const wheelKey = /^(?:[1-9]|1[0-2])[AB]$/;

function KeyChoice({
  value: key,
  setKey,
}: {
  value: string;
  setKey: (value: string) => void;
}) {
  const pair = keyPairs.find((p) => p.split("/").includes(key))?.split("/");
  const other = pair?.find((k) => k !== key);
  const validKey = wheelKey.test(key);
  return (
    <div className="tagEnergy">
      <label>
        Key
        <select name="key" value={key} onChange={(e) => setKey(e.target.value)}>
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
  );
}

function dirtyTags(values: TagValues, initial: TagValues) {
  const { title, artist, genre, key, energy } = values;
  const dirty =
    title !== initial.title ||
    artist !== initial.artist ||
    genre !== initial.genre ||
    key !== initial.key ||
    energy !== initial.energy;
  return dirty;
}

function preferencesChanged(
  song: Song,
  original: Song | undefined,
  { baseGenre, baseEnergy }: ReturnType<typeof tagDefaults>,
) {
  const changed =
    song.key !== original?.key ||
    song.title !== original?.title ||
    song.artist !== original?.artist ||
    (song.meta?.Genre ?? "") !== baseGenre ||
    (song.energy ?? 0) !== baseEnergy;
  return changed;
}

function tagPatch(
  values: TagValues,
  initial: TagValues,
  current: TagValues,
  original: Song,
  { baseGenre, baseEnergy }: ReturnType<typeof tagDefaults>,
) {
  const { title, artist, key, energy, genre } = values;
  const patch: LocalTags = {};
  const nextKey = displayKey(key === initial.key ? current.key : key);
  const nextTitle = (title === initial.title ? current.title : title).trim();
  const nextArtist = (
    artist === initial.artist ? current.artist : artist
  ).trim();
  const nextGenre = (genre === initial.genre ? current.genre : genre).trim();
  const nextEnergy = energy === initial.energy ? current.energy : energy;
  if (wheelKey.test(nextKey) && nextKey !== displayKey(original.key || ""))
    patch.key = nextKey;
  if (nextTitle !== original.title) patch.title = nextTitle;
  if (nextArtist !== original.artist) patch.artist = nextArtist;
  if (nextGenre !== baseGenre) patch.genre = nextGenre;
  if (nextEnergy && nextEnergy !== baseEnergy) patch.energy = nextEnergy;
  return patch;
}

function validCredit(
  original: Song | undefined,
  { title, artist, genre }: TagValues,
) {
  return (
    !!original &&
    !!title.trim() &&
    (!original.artist || !!artist.trim()) &&
    (!original.meta?.Genre || !!genre.trim())
  );
}

function reviewLabel(
  editor: GridEditor | undefined,
  index: number,
  count: number,
) {
  if (editor?.gridDirty) return "Save info & grid";
  if (index + 1 < count) return "Save & next";
  return count === 1 ? "Save changes" : "Save tags";
}

function invalidKey(key: string, initial: string) {
  return key !== initial && !!key.trim() && !wheelKey.test(displayKey(key));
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
  const defaults = tagDefaults(original, finding);
  const { baseGenre, baseEnergy } = defaults;
  const { suggestion, proposedTitle, proposedArtist, proposedGenre } =
    useSuggestedTags(song, finding);
  const current = tagValues(song);
  const single = count === 1;
  const [initialLink] = useState(() =>
    single ? savedChoice(localStorage, song) : undefined,
  );
  const [link, setLink] = useState(initialLink);
  const [title, setTitle] = useState(single ? current.title : proposedTitle);
  const [artist, setArtist] = useState(
    single ? current.artist : proposedArtist,
  );
  const [genre, setGenre] = useState(single ? current.genre : proposedGenre);
  const [key, setKey] = useState(current.key);
  const [energy, setEnergy] = useState(current.energy);
  const values = { title, artist, genre, key, energy };
  // Analysis can update the key, genre or energy while the grid tab is
  // open. Treat only changes to this draft as edits.
  const [initial] = useState(current);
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
  const keyError = invalidKey(key, initial.key)
    ? "Enter a key such as Am or 8A."
    : "";
  const valid = !!available && !keyError && validCredit(original, values);
  const dirty = dirtyTags(values, initial) || link !== initialLink;
  function reset() {
    setLink(initialLink);
    setTitle(initial.title);
    setArtist(initial.artist);
    setGenre(initial.genre);
    setKey(initial.key);
    setEnergy(initial.energy);
    report("");
  }
  function persist(clear = false) {
    if (!available) throw Error("Track changed. Reopen it from the library.");
    if (single && !clear && link !== initialLink) {
      chooseListing(localStorage, song, link);
      if (!dirtyTags(values, initial)) return;
    }
    const patch = clear
      ? undefined
      : tagPatch(values, initial, current, original, defaults);
    saved(saveTags(localStorage, original, patch, bindings));
  }
  function save(clear = false) {
    try {
      persist(clear);
      next();
    } catch {
      fail("Couldn’t save tags.");
    }
  }
  const changed = preferencesChanged(song, original, defaults);
  const mixes = splitMixTitle(
    shownTitle({ title, meta: song.meta }),
    song.meta?.Mix || creditOf(song).versionLabel,
  ).versions;

  function sourceInfo() {
    return (
      <>
        <div className="tagSource">
          <small>
            {count > 1 ? index + 1 + " of " + count + " · " : ""}Current info
          </small>
          <strong>
            {[song.artist, song.title].filter(Boolean).join(" / ")}
          </strong>
          {song.meta?.Genre}
        </div>
      </>
    );
  }

  function suggestions() {
    return (
      <>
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
      </>
    );
  }

  function details() {
    return (
      <>
        <TrackTagsButton song={song} />
        {single && (
          <TrackSources
            key={song.id}
            song={song}
            artist={artist}
            title={title}
            link={link}
            setLink={setLink}
          />
        )}
        <small role="status">{message}</small>
        {single && copies && (
          <CompareCopies id={song.id} tracks={copies(song.id)} />
        )}
        {single && /^[0-9a-f]{64}$/i.test(song.id) && (
          <small className="audioId" data-hint={"Audio ID · " + song.id}>
            Audio ID <code>{song.id.slice(0, 12)}</code>
          </small>
        )}
      </>
    );
  }

  function reviewError(editor?: GridEditor) {
    if (failure || editor?.error || keyError)
      return failure || editor?.error || keyError;
    return available ? "" : "Track changed. Reopen it from the library.";
  }
  function actions(editor?: GridEditor) {
    const error = reviewError(editor);
    return (
      <>
        {error && <span role="alert">{error}</span>}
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
            {reviewLabel(editor, index, count)}
          </button>
        </div>
      </>
    );
  }

  const form = (editor?: GridEditor) => (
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
      {!editor && sourceInfo()}
      {suggestions()}
      {!!mixes.length && (
        <div className="tagMix">
          <small>Mix</small> {mixes.join(" · ")}
        </div>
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
      {single && <KeyChoice value={displayKey(key)} setKey={setKey} />}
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
      {details()}
      {actions(editor)}
    </form>
  );
  return {
    form,
    persist,
    dirty,
    reset,
    valid,
    busy,
    available,
    keyError,
    fields: { title, artist, key },
    change: (name: "title" | "artist" | "key", value: string) =>
      ({ title: setTitle, artist: setArtist, key: setKey })[name](value),
  };
}

function CompareCopies({ id, tracks }: { id: string; tracks?: Song[] }) {
  if (!tracks?.length) return null;
  return (
    <details className="compareCopies">
      <summary>Compare {tracks.length} copies · BPM and cues</summary>
      <ul>
        {tracks.map((t) => {
          const count = cues(t).length;
          const plays = djPlays(t);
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
                <small>
                  {plays} {plays === 1 ? "play" : "plays"}
                </small>
              </span>
            </li>
          );
        })}
      </ul>
      <small>
        The library adds plays across copies. Each file keeps its own edits.
      </small>
    </details>
  );
}
