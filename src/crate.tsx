import { Empty } from "./empty";
import { ListEdge } from "./list-edge";
import { columnWidth, rowHeight, type ColumnSizes } from "./column-fit";
export type { ColumnSizes } from "./column-fit";
import { useTrackSelection } from "./track-selection";
import { Pop } from "./widgets";
import { PlayedContext } from "./mix-context";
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
import { type Song, complain } from "./api";
import { type Column, columnName } from "./layout";
import type { Playlist } from "./music";
import { Icon } from "./icons";
import {
  acceptsPlaylist,
  movingRow,
  placeTrack,
  draggedSongs,
} from "./track-drag";
import { canContribute, contribute } from "./collaborative-playlist";
import { sharedMove } from "./sharing";
import { roomOccurrence, type RoomSource } from "./shared-browser";
import { playlistPositions } from "./playlist-additions";
import { MissingTracks } from "./missing-tracks";
import { useComputers } from "./computers";
import { trackRow, type Field, type RowProps } from "./crate-row";
export { field } from "./crate-row";

export type Sort = { by: Field | "order"; desc: boolean };
const names = { title: "Title", ...columnName };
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

const columnWeights: Partial<Record<Field, number>> = {
  title: 2.2,
  artist: 1.35,
  album: 1.05,
  label: 0.8,
  genre: 0.8,
  comments: 1.1,
};
function columnStyle(
  sizes: ColumnSizes,
  keys: Field[],
  numbers: boolean,
  displayed: Playlist | undefined,
  tracks: number,
  scale: number,
  row: number,
  head: number,
) {
  const width = (k: Field) => columnWidth(k, scale, sizes);
  const digits = String(displayed?.ids.length ?? tracks).length;
  const gutter = numbers
    ? Math.ceil(
        (Math.max(2, digits) * 8 + (displayed?.overlay ? 20 : 14)) * scale,
      )
    : 0;
  return {
    "--columns":
      (gutter ? gutter + "px " : "") +
      keys
        .map((k) =>
          sizes[k]
            ? width(k) + "px"
            : "minmax(" + width(k) + "px," + (columnWeights[k] ?? 0.45) + "fr)",
        )
        .join(" "),
    "--min": keys.reduce((n, k) => n + width(k), gutter) + "px",
    "--row-height": row + "px",
    "--column-height": head + "px",
  } as CSSProperties;
}
function visibleRange(
  length: number,
  top: number,
  row: number,
  height: number,
) {
  const start =
    length < 80
      ? 0
      : Math.min(
          Math.max(0, length - 1),
          Math.max(0, Math.floor(top / row) - 5),
        );
  const end =
    length < 80
      ? length
      : Math.min(length, start + Math.ceil(height / row) + 12);
  return { start, end };
}
type HeaderProps = {
  sizes: ColumnSizes;
  resize?: (sizes: ColumnSizes) => void;
  sort: Sort;
  setSort: (s: Sort) => void;
  options: (p: Point) => void;
};
function ColumnHeaders({
  sizes,
  resize,
  sort,
  setSort,
  options,
  numbers,
  displayed,
  keys,
}: HeaderProps & { numbers: boolean; displayed?: Playlist; keys: Field[] }) {
  return (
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
          "date",
          "last",
          "rating",
          "count",
          "year",
          "kind",
        ].includes(k);
        const active = sort.by === k;
        return (
          <div className="columnHeading" key={k}>
            <button
              data-id={"sort-" + k}
              data-sort={
                active ? (sort.desc ? "descending" : "ascending") : "none"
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
  );
}

export const CrateRows = memo(function CrateRows({
  pane,
  favorites,
  reasons,
  badges,
  dropMatches,
  source,
  playlist: displayed,
  remote,
  sorting,
  sizes,
  resize,
  numbers,
  emptyMessage,
  afterRows,
  rows,
  all,
  missing,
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
}: RowProps &
  HeaderProps & {
    pane: number;
    source: string;
    emptyMessage?: ReactNode;
    afterRows?: ReactNode;
    playlist?: Playlist;
    remote?: RoomSource;
    sorting: boolean;
    /** The rows before any left the list. */
    all: Song[];
    missing: number;
    show: Column[];
    dense: boolean;
    actions: (s: Song, p: Point, occurrence?: number, bulk?: Song[]) => void;
  }) {
  // Rows of a computer that comes or goes.
  useComputers();
  const played = useContext(PlayedContext);
  const root = useRef<HTMLDivElement>(null),
    scale = useTextScale(),
    row = rowHeight(dense, scale),
    head = Math.ceil((dense ? 22 : 24) * (1 + (scale - 1) * 0.75));
  const [top, scroll] = useState(0),
    [limit, setLimit] = useState(0),
    [height, measure] = useState(300),
    [line, insertion] = useState<number>();
  function destination(e: DragEvent<HTMLDivElement>) {
    const el = e.currentTarget,
      y = e.clientY - el.getBoundingClientRect().top - head + el.scrollTop;
    const n = Math.floor(Math.max(0, y) / row);
    const after = y - n * row >= row / 2;
    return { n, after, gap: Math.min(rows.length, n + Number(after)) };
  }
  function roomDrop(data: DataTransfer) {
    if (!remote || sorting) return;
    const songs = draggedSongs(data);
    if (!songs.length) return;
    const origin = roomOccurrence(songs[0]);
    if (origin?.source === remote.source) {
      if (
        remote.organize &&
        remote.loaded &&
        songs.length === 1 &&
        songs[0].room_row &&
        origin.version === remote.version &&
        sort.by === "order" &&
        !sort.desc
      )
        return "move";
    } else if (canContribute(remote, songs)) return "copy";
  }
  const showingLine = line != null;
  useLayoutEffect(() => {
    if (!showingLine) return;
    const end = () => insertion(undefined);
    window.addEventListener("dragend", end);
    return () => window.removeEventListener("dragend", end);
  }, [showingLine]);
  useLayoutEffect(() => {
    const viewport = root.current!;
    const observer = new ResizeObserver(() => {
      measure(viewport.clientHeight);
      setLimit(viewport.scrollHeight - viewport.clientHeight);
    });
    observer.observe(viewport);
    observer.observe(viewport.querySelector('[role="list"]')!);
    observer.observe(viewport.querySelector(".trackFooter")!);
    return () => observer.disconnect();
  }, []);
  const selected = rows[index]?.id;
  const geometry = useRef({ row, head, height, index: NaN, selected });
  useLayoutEffect(() => {
    const n = root.current!;
    if (n.clientHeight <= head) return;
    const prior = geometry.current;
    const resized =
      prior.row !== row || prior.height !== height || prior.head !== head;
    const moved = prior.index !== index || prior.selected !== selected;
    geometry.current = { row, head, height, index, selected };
    // A hidden pane comes back as it was.
    if (!resized && !moved) return;
    // The DJ had scrolled away from the selection. Stay there.
    const at = index * prior.row - n.scrollTop;
    const away =
      !moved && (at <= -prior.row || at >= prior.height - prior.head);
    // A partial row at both edges can cost a whole track after a resize.
    // Reveal the selection in whole rows. Scrolling stays pixel-precise.
    const top = resized
      ? Math.round(n.scrollTop / prior.row) * row
      : n.scrollTop;
    const available = Math.max(1, Math.floor((n.clientHeight - head) / row));
    const start = Math.max(0, index - available + 1) * row;
    const next = away
      ? top
      : Math.max(start, Math.min(top, Math.max(0, index) * row));
    if (next !== n.scrollTop) n.scrollTop = next;
    scroll(n.scrollTop);
  }, [index, row, head, height, selected]);
  // Rows went or came back, as with their drive or to a playlist. The rest of
  // the list stays in place under the mouse.
  const listed = useRef({ rows, all });
  useLayoutEffect(() => {
    const old = listed.current;
    listed.current = { rows, all };
    if (
      !old.rows.length ||
      (old.rows.length === rows.length &&
        rows.every((t, i) => t.id === old.rows[i].id)) ||
      old.all.length !== all.length ||
      !all.every((t, i) => t.id === old.all[i].id)
    )
      return;
    const ids = all.map((t) => t.id);
    const first = Math.floor(top / row);
    const was = playlistPositions(ids, old.rows)?.[first] ?? first;
    const now = playlistPositions(ids, rows);
    const at = now ? now.findIndex((i) => i >= was) : was;
    const n = root.current!;
    n.scrollTop = top && (at < 0 ? rows.length : at) * row + (top % row);
    scroll(n.scrollTop);
  }, [rows, all, top, row]);
  const { start, end } = visibleRange(rows.length, top, row, height);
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
    select,
    remote,
  );
  const position = (n: number) => positions?.[n] ?? n;
  const keys: Field[] = ["title", ...show];
  const style = columnStyle(
    sizes,
    keys,
    numbers,
    displayed,
    rows.length,
    scale,
    row,
    head,
  );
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
  const view = {
    favorites,
    reasons,
    badges,
    dropMatches,
    numbers,
    rows,
    index,
    select,
    open,
    loaded,
    camelot,
    keys,
    played,
    displayed,
    playlist,
    root,
    selection,
    position,
    menu,
  };
  const repeats = new Map<string, number>();
  const id = "tracks-" + pane;
  function edge(end: boolean) {
    if (limit <= 1 || height - head < Math.max(52, row * 2)) return null;
    return (
      <div className="trackEdge">
        <ListEdge
          id={id}
          list="tracks"
          end={end}
          disabled={end ? top >= limit - 1 : top <= 1}
          jump={() => {
            const el = root.current!;
            el.scrollTop = end ? el.scrollHeight : 0;
          }}
        />
      </div>
    );
  }
  return (
    <div
      id={id}
      className="songs"
      data-point={"tracks-" + pane}
      data-playlist={playlist?.key}
      ref={root}
      style={style}
      onScroll={(e) => scroll(e.currentTarget.scrollTop)}
      onDragOver={(e) => {
        const drop = roomDrop(e.dataTransfer);
        if (drop) {
          e.preventDefault();
          e.dataTransfer.dropEffect = drop;
          insertion(drop === "move" ? destination(e).gap : rows.length);
          return;
        }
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
        const drop = roomDrop(e.dataTransfer);
        if (remote && drop) {
          e.preventDefault();
          const songs = draggedSongs(e.dataTransfer);
          const { n, after } = destination(e);
          const anchor = rows[n] ?? rows.at(-1);
          if (drop === "copy") void contribute(remote, songs).catch(complain);
          else if (anchor)
            void sharedMove(
              remote,
              songs[0],
              anchor,
              n >= rows.length || after,
            ).catch(complain);
          return;
        }
        if (!playlist || !acceptsPlaylist(e.dataTransfer, playlist)) return;
        e.preventDefault();
        const { n, after } = destination(e);
        const anchor =
          n < rows.length
            ? {
                index: position(n),
                id: rows[n].id,
                row: rows[n].listRow?.row,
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
      {edge(false)}
      {(playlist || remote) && line != null && (
        <div
          className="insertionLine"
          aria-hidden
          style={{ top: head + line * row - (line ? 1 : 0) }}
        />
      )}
      <ColumnHeaders
        sizes={sizes}
        resize={resize}
        sort={sort}
        setSort={setSort}
        options={options}
        numbers={numbers}
        displayed={displayed}
        keys={keys}
      />
      <div role="list" aria-label="Track list">
        <div style={{ height: start * row }} />
        {rows.slice(start, end).map((t, j) => {
          // By track, so that the others stay when one leaves or moves.
          const n = (repeats.get(t.id) ?? 0) + 1;
          repeats.set(t.id, n);
          return trackRow(t, start + j, view, t.id + "-" + n);
        })}
        <div style={{ height: (rows.length - end) * row }} />
      </div>
      <div className="trackFooter">
        {!rows.length &&
          !missing &&
          (emptyMessage ?? <Empty icon="song" name="No tracks" />)}
        <MissingTracks id={String(pane)} count={missing} />
        {afterRows}
      </div>
      {edge(true)}
      {selection.removal && <RemoveTracks {...selection.removal} />}
    </div>
  );
});

function RemoveTracks({
  list,
  shared,
  count,
  title,
  cancel,
  confirm,
}: NonNullable<ReturnType<typeof useTrackSelection>["removal"]>) {
  return (
    <Pop
      title={shared ? "Remove from shared playlist?" : "Remove from playlist?"}
      close={cancel}
    >
      <div className="duplicateTracks">
        <p>
          {count === 1 ? `“${title}”` : `${count} tracks`} will be removed from{" "}
          “{list}”{shared ? " for everyone" : ""}. Your files will stay where
          they are.
        </p>
        <div className="line">
          <button
            type="button"
            data-id="cancel-remove-rows"
            ref={(node) => {
              if (node) node.autofocus = true;
            }}
            onClick={cancel}
          >
            Cancel
          </button>
          <button type="button" data-id="confirm-remove-rows" onClick={confirm}>
            Remove
          </button>
        </div>
      </div>
    </Pop>
  );
}
