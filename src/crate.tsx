import { canDragSong, providerReference } from "./deck-drop";
import { badgeDetails, type Badge, type DropMatch } from "./discovery";
import { useTrackSelection } from "./track-selection";
import { PlayedContext } from "./mix-context";
import { startRowDrag } from "./row-drag";
import { useTextScale } from "./display";
import {
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
} from "react";
import {
  type Song,
  type DeckSlots,
  sides,
  cssSide,
  letter,
  clock,
  HZ,
  complain,
} from "./api";
import { type Column, columnName } from "./layout";
import { displayKey, keyHint, djPlays, tempo, type Playlist } from "./music";
import { Icon } from "./icons";
import { hint } from "./deck-hints";
import {
  acceptsPlaylist,
  grabTrack,
  movingRow,
  placeTrack,
} from "./track-drag";
import { playlistPositions } from "./playlist-additions";
import { Sleeve } from "./cover";

export type Sort = { by: "title" | Column | "order"; desc: boolean };
type Field = Exclude<Sort["by"], "order">;
const names = { title: "Title", ...columnName };
const tags: Partial<Record<Column, string>> = {
  album: "Album",
  genre: "Genre",
  rating: "Rating",
  date: "DateAdded",
  last: "LastPlayed",
  label: "Label",
  mix: "Mix",
  year: "Year",
  comments: "Comments",
  kind: "Kind",
  bitrate: "BitRate",
  sample: "SampleRate",
  size: "Size",
  composer: "Composer",
  remixer: "Remixer",
  grouping: "Grouping",
  number: "TrackNumber",
  disc: "DiscNumber",
  colour: "Colour",
};
const widths: Partial<Record<Field, number>> = {
  title: 120,
  artist: 75,
  bpm: 50,
  key: 43,
  plays: 71,
  local: 84,
  source: 92,
  length: 60,
  rating: 62,
  disc: 56,
  year: 54,
  size: 82,
  cue: 62,
  drop: 62,
  edit: 92,
  count: 82,
  kind: 78,
  comments: 180,
  info: 230,
  file: 155,
};
export function field(t: Song, k: Field, camelot: boolean) {
  switch (k) {
    case "title":
    case "artist":
      return t[k];
    case "key":
      return displayKey(t.key, camelot);
    case "bpm":
      return t.tagged ? t.marks.bpm : "";
    case "local":
      return t.localPlays ?? 0;
    case "source":
      return t.sourcePlays ?? 0;
    case "plays":
      return djPlays(t);
    case "file":
      return t.path.split(/[\\/]/).pop() ?? "";
    case "info":
      return t.path;
    case "edit":
      return t.id.slice(0, 8);
    case "cue":
    case "drop":
      return t.unavailable ? "" : t.marks[k];
    case "length":
      return Number(t.meta?.TotalTime) || "";
    case "count":
      return (
        (t.mine?.cues.length ?? 0) +
        (t.source?.cues.filter((c) => !t.mine?.hidden.includes(c.key)).length ??
          0)
      );
    default:
      return t.meta?.[tags[k] ?? ""] ?? "";
  }
}
function cell(t: Song, k: Field, camelot: boolean) {
  const v = field(t, k, camelot);
  if (v === "") return k === "bpm" && !t.unavailable ? "Set grid" : "";
  if (k === "length") return clock(Number(v) * HZ);
  if (k === "bpm") return tempo(Number(v));
  if (k === "size" && Number(v) > 0)
    return (Number(v) / 1048576).toFixed(1) + " MB";
  if (k === "cue" || k === "drop") return clock(Number(v));
  return String(v);
}
export type ColumnSizes = Partial<Record<Field, number>>;
function ColumnGrip({
  field,
  onSize,
}: {
  field: Field;
  onSize: (width?: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const min = field === "title" ? 72 : 36;
  function resize(px: number) {
    onSize(Math.max(min, Math.min(1600, Math.round(px))));
  }
  return (
    <div
      className="columnGrip"
      role="separator"
      tabIndex={0}
      aria-label={"Resize " + names[field]}
      aria-orientation="vertical"
      data-hint="Drag to resize · Double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          x: e.clientX,
          width: e.currentTarget.parentElement!.getBoundingClientRect().width,
        };
      }}
      onPointerMove={(e) => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
          resize(drag.current.width + e.clientX - drag.current.x);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={() => onSize()}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home"].includes(e.key)) return;
        e.stopPropagation();
        e.preventDefault();
        if (e.key === "Home") onSize();
        else
          resize(
            e.currentTarget.parentElement!.getBoundingClientRect().width +
              (e.key === "ArrowLeft" ? -10 : 10),
          );
      }}
    />
  );
}
export type Point = { x: number; y: number };
export function here(e: MouseEvent<HTMLElement>): Point {
  e.stopPropagation();
  e.preventDefault();
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX || e.clientY
    ? { x: e.clientX, y: e.clientY }
    : { x: r.left, y: r.bottom };
}

function dropHint(match: DropMatch) {
  const history = {
    practice: "These tracks have only been paired in practice",
    live: "These tracks have played together live",
    new: "No live pairing in saved sets",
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
    "Bass arrives " +
      match.beats +
      (match.beats === 1 ? " beat" : " beats") +
      " later on both",
    history,
  ]
    .filter(Boolean)
    .join(" · ");
}

export const CrateRows = memo(function CrateRows({
  pane,
  reasons,
  badges,
  dropMatches,
  source,
  playlist: displayed,
  sorting,
  sizes,
  resize,
  numbers,
  emptyMessage,
  rows,
  index,
  select,
  open,
  loaded,
  show,
  dense,
  sort,
  setSort,
  options,
  actions,
  camelot,
}: {
  pane: number;
  source: string;
  reasons?: ReadonlyMap<string, string>;
  badges?: ReadonlyMap<string, Badge>;
  dropMatches?: ReadonlyMap<string, DropMatch>;
  emptyMessage?: ReactNode;
  playlist?: Playlist;
  sorting: boolean;
  sizes: ColumnSizes;
  resize?: (sizes: ColumnSizes) => void;
  numbers: boolean;
  rows: Song[];
  index: number;
  select: (id: string, occurrence: number) => void;
  open: (song: Song, shift?: boolean) => void;
  loaded: DeckSlots<string>;
  show: Column[];
  dense: boolean;
  sort: Sort;
  setSort: (s: Sort) => void;
  options: (p: Point) => void;
  actions: (s: Song, p: Point, occurrence?: number, bulk?: Song[]) => void;
  camelot: boolean;
}) {
  const played = useContext(PlayedContext);
  const root = useRef<HTMLDivElement>(null),
    scale = useTextScale(),
    row = Math.ceil((dense ? 22 : 28) * (1 + (scale - 1) * 0.82)),
    head = Math.ceil((dense ? 22 : 24) * (1 + (scale - 1) * 0.75));
  const width = (k: Field) =>
    sizes[k] ?? Math.ceil((widths[k] ?? 111) * (1 + (scale - 1) * 0.83));
  const [top, scroll] = useState(0),
    [height, measure] = useState(300),
    [line, insertion] = useState<number>();
  function destination(e: DragEvent<HTMLDivElement>) {
    const el = e.currentTarget,
      y = e.clientY - el.getBoundingClientRect().top - head + el.scrollTop;
    const n = Math.floor(Math.max(0, y) / row);
    const after = y - n * row >= row / 2;
    return { n, after, gap: Math.min(rows.length, n + Number(after)) };
  }
  const showingLine = line != null;
  useLayoutEffect(() => {
    if (!showingLine) return;
    const end = () => insertion(undefined);
    window.addEventListener("dragend", end);
    return () => window.removeEventListener("dragend", end);
  }, [showingLine]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      measure(entry.contentRect.height),
    );
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  const selected = rows[index]?.id;
  useLayoutEffect(() => {
    const n = root.current!,
      y = index * row;
    if (y < n.scrollTop) n.scrollTop = y;
    if (y + row + head > n.scrollTop + n.clientHeight)
      n.scrollTop = y + row + head - n.clientHeight;
    scroll(n.scrollTop);
  }, [index, row, head, height, selected]);
  const start =
    rows.length < 80
      ? 0
      : Math.min(
          Math.max(0, rows.length - 1),
          Math.max(0, Math.floor(top / row) - 5),
        );
  const end =
    rows.length < 80
      ? rows.length
      : Math.min(rows.length, start + Math.ceil(height / row) + 12);
  // Keep playlist numbers and column widths stable during a background sort.
  // As before, only allow playlist edits once the new order is committed.
  const playlist = sorting ? undefined : displayed;
  const positions = useMemo(
    () => displayed && playlistPositions(displayed.ids, rows),
    [displayed, rows],
  );
  const selection = useTrackSelection(
    root,
    source,
    rows,
    index,
    playlist,
    positions,
    sorting,
  );
  const position = (n: number) => positions?.[n] ?? n;
  const digits = String(displayed?.ids.length ?? rows.length).length;
  const gutter = numbers
    ? Math.ceil(
        (Math.max(2, digits) * 8 + (displayed?.overlay ? 20 : 14)) * scale,
      )
    : 0;
  const keys: Field[] = ["title", ...show];
  const style = {
    "--columns":
      (gutter ? gutter + "px " : "") +
      keys
        .map((k) =>
          sizes[k]
            ? width(k) + "px"
            : "minmax(" +
              width(k) +
              "px," +
              (k === "title" ? 2.2 : k === "artist" ? 1.35 : 0.45) +
              "fr)",
        )
        .join(" "),
    "--min": keys.reduce((n, k) => n + width(k), gutter) + "px",
    "--row-height": row + "px",
    "--column-height": head + "px",
  } as CSSProperties;
  const menu = (t: Song, e: MouseEvent<HTMLElement>, pos: number) => {
    select(t.id, pos);
    const group = selection.items;
    const bulk =
      group?.has(pos) && group.size > 1
        ? rows.filter((_, i) => group.has(i))
        : undefined;
    if (!bulk) selection.choose(pos, e);
    actions(t, here(e), playlist ? position(pos) : undefined, bulk);
  };
  return (
    <div
      className="songs"
      data-point={"tracks-" + pane}
      data-playlist={playlist?.key}
      ref={root}
      style={style}
      onScroll={(e) => scroll(e.currentTarget.scrollTop)}
      onDragOver={(e) => {
        if (!playlist || !acceptsPlaylist(e.dataTransfer, playlist)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = movingRow(e.dataTransfer, playlist)
          ? "move"
          : "copy";
        insertion(destination(e).gap);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          insertion(undefined);
      }}
      onDrop={(e) => {
        insertion(undefined);
        if (!playlist || !acceptsPlaylist(e.dataTransfer, playlist)) return;
        e.preventDefault();
        const { n, after } = destination(e);
        const anchor =
          n < rows.length
            ? {
                index: position(n),
                id: rows[n].id,
                after,
              }
            : undefined;
        void placeTrack(e.dataTransfer, playlist, anchor)
          .then((id) => {
            // A manual position belongs to the playlist, regardless of the
            // column the user had sorted by when they made the drop.
            if (
              id &&
              sort.by !== "order" &&
              root.current?.dataset.playlist === playlist.key
            )
              setSort({ by: "order", desc: false });
          })
          .catch(complain);
      }}
    >
      {playlist && line != null && (
        <div
          className="insertionLine"
          aria-hidden
          style={{ top: head + line * row - (line ? 1 : 0) }}
        />
      )}
      <div className="songHead" onContextMenu={(e) => options(here(e))}>
        {numbers && (
          <button
            data-id="sort-order"
            className="positionHead"
            aria-label={displayed ? "Playlist position" : "Library order"}
            data-hint={
              displayed ? "Restore playlist order" : "Restore library order"
            }
            data-sort={sort.by === "order" ? "ascending" : "none"}
            onClick={() => setSort({ by: "order", desc: false })}
          >
            #
          </button>
        )}
        {keys.map((k) => {
          const first = [
            "plays",
            "source",
            "local",
            "date",
            "last",
            "rating",
            "count",
            "year",
          ].includes(k);
          const active = sort.by === k;
          return (
            <div className="columnHeading" key={k}>
              <button
                data-id={"sort-" + k}
                data-sort={
                  active ? (sort.desc ? "descending" : "ascending") : "none"
                }
                data-hint={
                  k === "plays" ? "Local plays plus imported plays" : undefined
                }
                onClick={() =>
                  setSort({ by: k, desc: active ? !sort.desc : first })
                }
              >
                {names[k]}
                {active && (
                  <span className={sort.desc ? "" : "ascending"}>
                    <Icon name="down" size={10} />
                  </span>
                )}
              </button>
              {resize && (
                <ColumnGrip
                  field={k}
                  onSize={(value) => {
                    const next = { ...sizes };
                    if (value === undefined) delete next[k];
                    else next[k] = value;
                    resize(next);
                  }}
                />
              )}
            </div>
          );
        })}
        <button
          data-id="columns"
          aria-label="Choose columns"
          className="columnButton"
          onClick={(e) => options(here(e))}
        >
          <Icon name="columns" size={14} />
        </button>
      </div>
      <div role="list" aria-label="Track list">
        <div style={{ height: start * row }} />
        {rows.slice(start, end).map((t, j) => {
          const slot = position(start + j);
          const added = displayed?.overlay?.placed.has(slot);
          const badge = badges?.get(t.id);
          const reference = t.unavailable && providerReference(t.id);
          const match = dropMatches?.get(t.id);
          const badgeHint =
            badge &&
            (match
              ? (badge === "marked" ? badgeDetails.marked + " · " : "") +
                dropHint(match)
              : badgeDetails[badge]);
          const on = sides.filter((i) => loaded[i] === t.id);
          const label = on.length
            ? "Loaded on " +
              (on.length === 1 ? "deck " : "decks ") +
              on.map(letter).join(", ") +
              " · "
            : "";
          const begin = (data: DataTransfer) => {
            select(t.id, start + j);
            return grabTrack(
              data,
              t,
              playlist && {
                list: playlist,
                index: slot,
                fixed: !!playlist.overlay && !added,
              },
            );
          };
          return (
            <div
              key={t.id + "-" + (j + start)}
              className={[
                "song",
                (selection.items?.has(start + j) ?? start + j === index)
                  ? "selected"
                  : "",
                on.length ? "loaded " + cssSide(on[0]) : "",
                played.has(t.id) ? "played" : "",
                t.unavailable ? "missing" : "",
              ].join(" ")}
              data-position={slot + 1}
              data-addition={added || undefined}
              data-track={t.id}
              data-beatport={t.beatport?.id}
              data-private={t.privateList || t.privateTrack || undefined}
              data-loaded={on.map(letter).join(",")}
              role="listitem"
              tabIndex={start + j === index ? 0 : -1}
              aria-haspopup="dialog"
              aria-label={
                label +
                (played.has(t.id) ? "Played this session · " : "") +
                t.title +
                " · " +
                t.artist +
                (t.unavailable ? " · " + t.unavailable : "") +
                (added ? " · Local addition" : "")
              }
              aria-posinset={start + j + 1}
              aria-setsize={rows.length}
              onClick={(e) => {
                if ((e.target as Element).closest("button")) return;
                e.currentTarget.focus({ preventScroll: true });
                select(t.id, start + j);
                if (selection.choose(start + j, e)) return;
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
              onContextMenu={(e) => menu(t, e, start + j)}
              draggable={canDragSong(t)}
              onPointerDown={(e) => {
                if (
                  canDragSong(t) &&
                  root.current &&
                  !(e.target as Element).closest("button")
                )
                  startRowDrag(e.nativeEvent, root.current, begin);
              }}
              onDragStart={(e) => begin(e.dataTransfer)}
            >
              {numbers && (
                <span
                  className="rowPosition"
                  data-hint={added ? "Added in Selecta only" : undefined}
                >
                  {added && <span aria-hidden="true">+</span>}
                  {slot + 1}
                </span>
              )}
              {keys.map((k) => (
                <span
                  key={k}
                  {...(k === "key" ? keyHint(t.key, camelot) : {})}
                  {...(k === "title" && reasons?.has(t.id)
                    ? { "data-hint": t.title + " · " + reasons.get(t.id) }
                    : {})}
                  data-hint-clip={k === "title" || k === "artist" || undefined}
                  className={"cell " + k + (k === "title" ? " trackCell" : "")}
                >
                  {k === "title" && (
                    <>
                      {!numbers && added && (
                        <span
                          className="addedInline"
                          data-hint="Added in Selecta only"
                        >
                          +{" "}
                        </span>
                      )}
                      {on.map((i) => (
                        <b key={i} className={cssSide(i)} />
                      ))}
                      {/* Covers stay in one column; status marks follow them. */}
                      {reference ? (
                        <span
                          className="referenceBadge"
                          data-hint={t.unavailable}
                        >
                          {reference === "SoundCloud" ? "SC" : "BP"} link
                        </span>
                      ) : (
                        <Sleeve id={t.id} skip={!!t.unavailable || t.remote} />
                      )}
                      {badge && (
                        <span
                          className="recommendBadge"
                          role="img"
                          aria-label={badgeHint}
                          data-hint={badgeHint}
                        >
                          {
                            {
                              marked: "◆",
                              delayed: "⇊",
                              release: "✦",
                              added: "✚",
                              practice: "♬",
                              debut: "☆",
                              livePair: "●",
                              practicedPair: "◇",
                            }[badge]
                          }
                        </span>
                      )}
                      {(t.privateList || t.privateTrack) && (
                        <span
                          className="trackPrivacy"
                          {...hint(
                            "Private track",
                            "Stays on this computer. A B2B room asks before sharing it.",
                          )}
                        >
                          <Icon name="lock" size={13} />
                        </span>
                      )}
                      {t.unavailable && !reference && (
                        <span
                          data-hint={t.unavailable}
                          aria-label={t.unavailable}
                        >
                          <Icon
                            name={t.beatport ? "update" : "warning"}
                            size={t.beatport ? 14 : 13}
                          />
                        </span>
                      )}
                    </>
                  )}
                  {cell(t, k, camelot)}
                </span>
              ))}
            </div>
          );
        })}
        <div style={{ height: (rows.length - end) * row }} />
      </div>
      {!rows.length && (emptyMessage ?? <p>No tracks in this view</p>)}
    </div>
  );
});
