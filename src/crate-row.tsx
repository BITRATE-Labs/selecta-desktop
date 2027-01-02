import { borrowedCopy } from "./room-copies";
import { canDragSong, elsewhere, providerReference } from "./deck-drop";
import { badgeDetails, type Badge, type DropMatch } from "./discovery";
import type { useTrackSelection } from "./track-selection";
import { TrackStar, type Favorites } from "./track-visibility";
import { MixStar } from "./mix-list";
import { NoteButton } from "./library-note-card";
import { noteText } from "./library-notes";
import { startRowDrag } from "./row-drag";
import type { MouseEvent, RefObject } from "react";
import {
  type Song,
  type DeckSlots,
  sides,
  cssSide,
  letter,
  clock,
  HZ,
} from "./api";
import type { Column } from "./layout";
import { displayKey, keyHint, djPlays, tempo, type Playlist } from "./music";
import { cues } from "./markers";
import { gridHint } from "./room-cues";
import { SourceMark } from "./source-marks";
import { WaitingTempo } from "./waiting-tempo";
import { Icon } from "./icons";
import { grabTrack, refused } from "./track-drag";
import { Sleeve } from "./cover";
import { FaceOf } from "./friend-face";
import { SourcePicture } from "./source-row";
import { audioFormat, shownTitle, trackColor } from "./track-columns";
import { TrackName } from "./track-name";
import { displayed, creditOf } from "./display-credits";
import { isComputer } from "./computer-rows";
import { offline } from "./computers";
import { TagChips } from "./track-tag-editor";

export type Field = "title" | Column;
const tags: Partial<Record<Column, string>> = {
  album: "Album",
  genre: "Genre",
  rating: "Rating",
  date: "DateAdded",
  last: "LastPlayed",
  label: "Label",
  year: "Year",
  grouping: "Grouping",
};
function trackMetadata(t: Song, k: Column) {
  switch (k) {
    case "colour":
      return trackColor(t.meta?.Colour)?.name ?? "";
    case "from":
      return t.from?.name ?? "";
    case "kind":
      return audioFormat(t).quality;
    case "info":
      return t.path;
    default:
      return t.meta?.[tags[k] ?? ""] ?? "";
  }
}
export function field(t: Song, k: Field, camelot: boolean) {
  switch (k) {
    case "title":
      return shownTitle(displayed(t));
    case "artist":
      return creditOf(t).artist;
    case "comments":
    case "playlistNote":
      return noteText(t, k === "playlistNote");
    case "key":
      return displayKey(t.key, camelot);
    case "bpm":
      return t.tagged ? t.marks.bpm : "";
    case "plays":
      return djPlays(t);
    case "length":
      return Number(t.meta?.TotalTime) || "";
    case "count":
      return cues(t).length;
    default:
      return trackMetadata(t, k);
  }
}
function cell(t: Song, k: Field, camelot: boolean) {
  if (k === "comments" || k === "playlistNote")
    return <NoteButton song={t} playlist={k === "playlistNote"} />;
  const v = field(t, k, camelot);
  if (v === "")
    return k === "bpm" && !t.unavailable ? <WaitingTempo song={t} /> : "";
  if (k === "length") return clock(Number(v) * HZ);
  if (k === "bpm") return tempo(Number(v));
  if (k === "kind") return audioFormat(t).label;
  if (k === "colour")
    return (
      <i
        className="trackColor"
        role="img"
        aria-label={String(v)}
        data-hint={v}
        style={{ background: trackColor(t.meta?.Colour)?.css }}
      />
    );
  if (k === "from" && t.from)
    return (
      <span
        className="trackSource"
        role="img"
        aria-label={t.from.name}
        data-hint={t.from.name}
      >
        <SourcePicture source={t.from} />
      </span>
    );
  return String(v);
}
export type RowProps = {
  favorites: Favorites;
  reasons?: ReadonlyMap<string, string>;
  badges?: ReadonlyMap<string, Badge>;
  dropMatches?: ReadonlyMap<string, DropMatch>;
  numbers: boolean;
  rows: Song[];
  index: number;
  select: (id: string, occurrence: number) => void;
  open: (song: Song, shift?: boolean) => void;
  loaded: DeckSlots<string>;
  camelot: boolean;
};
type RowView = RowProps & {
  keys: Field[];
  played: ReadonlySet<string>;
  displayed?: Playlist;
  playlist?: Playlist;
  root: RefObject<HTMLDivElement | null>;
  selection: ReturnType<typeof useTrackSelection>;
  position: (index: number) => number;
  menu: (t: Song, e: MouseEvent<HTMLElement>, pos: number) => void;
};

function dropHint(match: DropMatch) {
  const history = {
    practice: "Practiced together",
    live: "Played together live",
    new: "",
    unknown: "",
  }[match.history];
  return [
    "Deck " +
      match.deck +
      " at " +
      clock(match.source) +
      (match.candidate == null
        ? ""
        : " ↔ this track at " + clock(match.candidate)),
    "Bass +" + match.beats + (match.beats === 1 ? " beat" : " beats"),
    history,
  ]
    .filter(Boolean)
    .join(" · ");
}

function rowDetails(
  t: Song,
  n: number,
  { position, displayed, badges, dropMatches, loaded }: RowView,
) {
  const slot = position(n);
  const added = displayed?.overlay?.placed.has(slot);
  const badge = badges?.get(t.id);
  const reference = t.unavailable && providerReference(t.id);
  // A row in the list of another computer, not one kept from there.
  const far = isComputer(t.id) && t.away === undefined;
  const issue = t.unavailable || (far && offline(t.id));
  const match = dropMatches?.get(t.id);
  const badgeHint =
    badge &&
    (match
      ? (badge === "marked" || badge === "favorite"
          ? badgeDetails[badge] + " · "
          : "") + dropHint(match)
      : badgeDetails[badge]);
  const copy = borrowedCopy(t);
  const on = sides.filter((i) => loaded[i] === (copy?.file ?? t.id));
  const label = on.length
    ? "Loaded on " +
      (on.length === 1 ? "deck " : "decks ") +
      on.map(letter).join(", ") +
      " · "
    : "";
  const supplier = t.friendPlay
    ? "Play from " + t.friendPlay.from + "’s Vault"
    : copy && "Shared by " + copy.name;
  return {
    slot,
    added,
    badge,
    reference,
    far,
    issue,
    badgeHint,
    on,
    label,
    supplier,
  };
}
type Details = ReturnType<typeof rowDetails>;

function rowClass(
  t: Song,
  n: number,
  { selection, index, played }: RowView,
  { on, issue, far }: Details,
) {
  return [
    "song",
    (selection.items?.has(n) ?? n === index) ? "selected" : "",
    on.length ? "loaded " + cssSide(on[0]) : "",
    played.has(t.id) ? "played" : "",
    issue ? "missing" : "",
    far && issue ? "far" : "",
  ].join(" ");
}

function rowLabel(
  t: Song,
  played: ReadonlySet<string>,
  { label, issue, added, supplier }: Details,
) {
  return (
    label +
    (played.has(t.id) ? "Played this session · " : "") +
    shownTitle(displayed(t)) +
    " · " +
    creditOf(t).artist +
    (supplier ? " · " + supplier : "") +
    (issue ? " · " + issue : "") +
    (added ? " · Local addition" : "")
  );
}

function sourceMarks(t: Song, supplier: Details["supplier"]) {
  const { friendPlay } = t;
  return (
    <>
      {(t.privateList || t.privateTrack) && (
        <span
          className="trackPrivacy"
          role="img"
          aria-label={t.lockReason || "Private track"}
          data-hint={t.lockReason || "Private track"}
          data-hint-soon
        >
          <Icon name="lock" size={13} />
        </span>
      )}
      {supplier && !(friendPlay && !friendPlay.target.reference) && (
        // In their own library every row would say the same.
        <span
          className="sharedAudio"
          role="img"
          aria-label={supplier}
          data-hint={supplier}
          data-hint-soon
        >
          {friendPlay ? (
            <FaceOf id={friendPlay.target.ownerId} name={friendPlay.from} />
          ) : (
            <Icon name="people" size={14} />
          )}
        </span>
      )}
      {t.vaulted && (
        <span
          className="trackPrivacy"
          role="img"
          aria-label={t.vaultEntry ? "Vault only" : "In your vault"}
          data-hint={
            t.vaultEntry
              ? "Vault only · Loading downloads a local copy"
              : "In your vault"
          }
        >
          <Icon name="cloud" size={13} />
        </span>
      )}
    </>
  );
}

function titleMarks(
  t: Song,
  numbers: boolean,
  { added, reference, badge, badgeHint, issue, supplier }: Details,
) {
  return (
    <>
      {!numbers && added && (
        <span className="addedInline" data-hint="Only in Selecta">
          +{" "}
        </span>
      )}
      {reference && (
        <span
          className="referenceBadge"
          data-hint={reference + " · " + t.unavailable}
          data-hint-soon
        >
          {reference === "Spotify" || reference === "TIDAL" ? (
            <Icon name="disc" size={14} />
          ) : (
            <SourceMark
              name={reference === "SoundCloud" ? "soundcloud" : "beatport"}
              size={14}
            />
          )}
          <span className="sr">{reference} </span>
          <span className="referenceLabel">link</span>
        </span>
      )}
      {badge && (
        <span
          className="recommendBadge"
          data-badge={badge}
          role="img"
          aria-label={badgeHint}
          data-hint={badgeHint}
        >
          {
            {
              marked: "◆",
              favorite: "★",
              delayed: "⇊",
              release: "✦",
              added: "✚",
              practice: "♬",
              debut: "○",
              livePair: "●",
              practicedPair: "◇",
            }[badge]
          }
        </span>
      )}
      {sourceMarks(t, supplier)}
      {issue && (!reference || t.friendIssue) && (
        <span data-hint={issue} aria-label={issue}>
          <Icon
            name={t.beatport ? "update" : "warning"}
            size={t.beatport ? 14 : 13}
          />
        </span>
      )}
    </>
  );
}

function trackHint(
  t: Song,
  k: Field,
  camelot: boolean,
  reasons: RowView["reasons"],
) {
  if (k === "key") return keyHint(t.key, camelot);
  if (k === "bpm" && t.tagged)
    return {
      "data-hint":
        gridHint(t, t.onGrid ?? t.has_grid) +
        (t.analysis && t.analysis.bpm !== t.marks.bpm
          ? " · Selecta estimate " + t.analysis.bpm + " BPM"
          : ""),
    };
  if (k === "title" && reasons?.has(t.id))
    return {
      "data-hint": shownTitle(displayed(t)) + " · " + reasons.get(t.id),
    };
}

function trackTitle(
  t: Song,
  active: boolean,
  { favorites, numbers, reasons, camelot }: RowView,
  details: Details,
) {
  const { on, far, issue } = details;
  return (
    <span key="title" className="cell title trackCell">
      {on.map((i) => (
        <b key={i} className={cssSide(i)} />
      ))}
      <Sleeve id={t.id} skip={!!t.unavailable || t.remote} />
      <span
        className="rowTitle"
        data-hint-clip
        {...trackHint(t, "title", camelot, reasons)}
      >
        <TrackName song={t} />
      </span>
      {t.mixRow ? (
        <MixStar row={t.mixRow} title={t.title} active={active} />
      ) : (
        <TrackStar song={t} favorites={favorites} active={active} />
      )}
      {t.mixRow && (
        <span className="mixNote" data-hint={t.mixRow.note}>
          {t.mixRow.note}
        </span>
      )}
      {titleMarks(t, numbers, details)}
      {!!t.tags?.length && <TagChips tags={t.tags} />}
      {t.historyDJ && (
        <span className="copyCount" data-hint={"Played by " + t.historyDJ}>
          {t.historyDJ}
        </span>
      )}
      {!!t.copyCount && (
        <small
          className="copyCount"
          data-hint="Plays include all copies. Compare files in Edit track info."
        >
          {t.copyCount} copies
        </small>
      )}
      {far && active && issue && <small className="rowIssue">{issue}</small>}
    </span>
  );
}

function trackCells(t: Song, n: number, view: RowView, details: Details) {
  const { keys, reasons, camelot, index } = view;
  return keys.map((k) =>
    k === "title" ? (
      trackTitle(t, n === index, view, details)
    ) : (
      <span
        key={k}
        {...trackHint(t, k, camelot, reasons)}
        data-hint-clip={k === "artist" || undefined}
        className={"cell " + k}
      >
        {cell(t, k, camelot)}
      </span>
    ),
  );
}

export function trackRow(t: Song, n: number, view: RowView, key: string) {
  const {
    root,
    playlist,
    rows,
    played,
    index,
    select,
    open,
    selection,
    menu,
    numbers,
  } = view;
  const details = rowDetails(t, n, view);
  const { slot, added, on } = details;
  const begin = (data: DataTransfer) => {
    const picked = selection.items;
    const fixed = !!playlist?.overlay && !added;
    // In the DJ's own playlist, a drag moves the row it holds.
    const several =
      (!playlist || fixed) && picked?.has(n) && picked.size > 1
        ? rows.filter((_, i) => picked.has(i))
        : undefined;
    if (!several) select(t.id, n);
    return grabTrack(
      data,
      t,
      playlist && { list: playlist, index: slot, fixed },
      several,
    );
  };
  return (
    <div
      key={key}
      className={rowClass(t, n, view, details)}
      data-position={slot + 1}
      data-addition={added || undefined}
      data-track={t.id}
      data-beatport={t.beatport?.id}
      data-private={t.privateList || t.privateTrack || undefined}
      data-loaded={on.map(letter).join(",")}
      role="listitem"
      tabIndex={n === index ? 0 : -1}
      aria-haspopup="dialog"
      aria-label={rowLabel(t, played, details)}
      aria-posinset={n + 1}
      aria-setsize={rows.length}
      onClick={(e) => {
        if ((e.target as Element).closest("button")) return;
        e.currentTarget.focus({ preventScroll: true });
        select(t.id, n);
        if (selection.choose(n, e)) return;
        if (
          e.shiftKey &&
          e.detail === 1 &&
          !e.button &&
          !(e.target as Element).closest("button")
        )
          open(t, true);
      }}
      onDoubleClick={(e) => {
        if (
          e.button ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          (e.target as Element).closest("button")
        )
          return;
        e.preventDefault();
        open(t);
      }}
      onContextMenu={(e) => menu(t, e, n)}
      draggable={canDragSong(t)}
      onPointerDown={(e) => {
        if (
          canDragSong(t) &&
          root.current &&
          !(e.target as Element).closest("button")
        )
          startRowDrag(
            e.nativeEvent,
            root.current,
            begin,
            elsewhere(t) ? (under) => refused(root.current!, under) : undefined,
          );
      }}
      onDragStart={(e) => begin(e.dataTransfer)}
    >
      {numbers && (
        <span
          className="rowPosition"
          data-hint={added ? "Only in Selecta" : undefined}
        >
          {added && <span aria-hidden="true">+</span>}
          {slot + 1}
        </span>
      )}
      {trackCells(t, n, view, details)}
    </div>
  );
}
