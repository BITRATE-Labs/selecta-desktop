import {
  memo,
  useLayoutEffect,
  type Ref,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  sides,
  songMap,
  letter,
  cssSide,
  send,
  complain,
  type Song,
  type Library,
  type Four,
  type Side,
} from "./api";
import { notCached, OpenBeatport } from "./beatport";
import { here, type Point } from "./crate";
import {
  acceptsPlaylist,
  movingRow,
  placeTrack,
  saveAddition,
} from "./track-drag";
import { withAdditions } from "./playlist-additions";
import { useSources, type WalkSources } from "./source-window";
import { exactId, rowSource, selectedEpoch } from "./rekordbox";
import { practiceLists } from "./demo-library";
import { columnName, columns, type Column } from "./layout";
import { links, providerNames, type Playlist } from "./music";
import { Icon, type Glyph } from "./icons";
import { OpenSampler } from "./sample-editor";
import { useContext } from "react";
import { Pop } from "./widgets";
import { hint as card } from "./deck-hints";

export const defaultFields: Column[] = ["artist", "key", "bpm", "plays"];
export const folder = (path: string) => path.replace(/[/\\][^/\\]+$/, "");
const folderName = (path: string) => path.split(/[/\\]/).pop() || path;
export function libraryIndex(lib: Library) {
  const items = songMap(lib.songs);
  const builtIn = new Set([...lib.demos, ...(lib.practice ?? [])]);
  const sources = links(lib.catalog);
  const layers = new Map(
    lib.catalog?.additions
      ?.filter(
        (l) =>
          l.source === null ||
          sources.some(({ link }) => link.file === l.source),
      )
      .map((l) => [l.key, l]),
  );
  const practice = practiceLists(lib).map((l) => withAdditions(l, layers));
  const lists = [
    ...practice,
    ...(lib.beatport?.lists ?? []).map((l) => withAdditions(l, layers)),
    ...(lib.catalog?.playlists ?? []),
    ...sources.flatMap(({ link }) =>
      link.lists.map((l) => withAdditions(l, layers, link)),
    ),
  ];
  const folders = new Map<string, Song[]>();
  for (const t of lib.songs)
    if (!builtIn.has(t.id) && !t.unavailable) {
      const name = folder(t.path);
      if (!folders.has(name)) folders.set(name, []);
      folders.get(name)!.push(t);
    }
  const byList = new Map(lists.map((l) => [l.key, l]));
  return {
    items,
    folders: [...folders.keys()].sort(),
    byList,
    practice,
    hasSource(source: string) {
      return sources.some(
        ({ key }) =>
          source === key ||
          source === key + "-missing" ||
          (key === "xml" && source === "missing"),
      );
    },
    pick(source: string): Song[] {
      if (source === "all") return lib.songs;
      if (source === "local")
        return lib.songs.filter((t) => !builtIn.has(t.id) && !t.unavailable);
      if (source === "beatport") return lib.beatport?.tracks ?? [];
      for (const { key, link } of sources) {
        const missing =
          source === (key === "xml" ? "missing" : key + "-missing");
        if (source === key || missing)
          return lib.songs.filter(
            (t) =>
              (!missing || t.unavailable) &&
              (link.items[t.id] || rowSource(t.id) === key),
          );
      }
      if (source === "demo") return lib.songs.filter((t) => builtIn.has(t.id));
      return (
        folders.get(source) ??
        byList
          .get(source)
          ?.ids.map((id) => items.get(id))
          .filter((t): t is Song => !!t) ??
        []
      );
    },
  };
}

function Flyout({
  at,
  label,
  close,
  children,
}: {
  at: Point;
  label: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    const arrange = () => {
      d.style.left =
        Math.max(6, Math.min(at.x, window.innerWidth - d.offsetWidth - 8)) +
        "px";
      d.style.top =
        Math.max(6, Math.min(at.y, window.innerHeight - d.offsetHeight - 8)) +
        "px";
    };
    arrange();
    const monitor = new ResizeObserver(arrange);
    monitor.observe(d);
    window.addEventListener("resize", arrange);
    return () => {
      monitor.disconnect();
      window.removeEventListener("resize", arrange);
      d.close();
    };
  }, [at]);
  return (
    <dialog
      className="libraryMenu"
      aria-label={label}
      ref={dialog}
      onCancel={close}
      onPointerDown={(e) => {
        if (e.target === dialog.current) close();
      }}
      onContextMenu={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      <div>{children}</div>
    </dialog>
  );
}

export function Columns({
  at,
  fields,
  numbers,
  choose,
  close,
  ordered,
  resetSort,
}: {
  at: Point;
  fields: Column[];
  numbers: boolean;
  choose: (c: Column[], numbers: boolean) => void;
  close: () => void;
  ordered: boolean;
  resetSort: () => void;
}) {
  return (
    <Flyout at={at} label="Choose columns" close={close}>
      <div className="line">
        <strong>Columns for this pane</strong>
        <span className="grow" />
        <button className="bare" onClick={() => choose(defaultFields, true)}>
          Reset
        </button>
      </div>
      <div className="fieldChoices">
        <label className="check">
          <input
            type="checkbox"
            data-id="field-order"
            checked={numbers}
            onChange={() => choose(fields, !numbers)}
          />
          # Position
        </label>
        {columns.map((k) => (
          <label key={k} className="check">
            <input
              type="checkbox"
              data-id={"field-" + k}
              checked={fields.includes(k)}
              onChange={() => {
                const next = new Set(fields);
                if (!next.delete(k)) next.add(k);
                choose(
                  columns.filter((c) => next.has(c)),
                  numbers,
                );
              }}
            />
            {columnName[k]}
          </label>
        ))}
      </div>
      <div className="line">
        {ordered && <button onClick={resetSort}>Playlist order</button>}
        <span className="grow" />
        <button data-id="close-columns" className="primary" onClick={close}>
          Done
        </button>
      </div>
    </Flyout>
  );
}

export function TrackOptions({
  playlist,
  at,
  occurrence,
  song,
  close,
  lib,
  source,
  rename,
  put,
  can,
}: {
  at: Point;
  occurrence?: number;
  playlist?: Playlist;
  song: Song;
  close: () => void;
  lib: Library;
  source: string;
  rename: (id: string) => void;
  put: (i: Side, t: Song) => void;
  can: Four<boolean>;
}) {
  const editSample = useContext(OpenSampler);
  const openBeatport = useContext(OpenBeatport);
  const lists = lib.catalog?.playlists ?? [];
  const current = lists.find((l) => l.key === source);
  const pick = (key: string, add: boolean) =>
    exactId(song.id)
      .then((id) =>
        send("playlist", {
          action: add ? "include" : "remove_at",
          key,
          id,
          index: add ? undefined : occurrence,
        }),
      )
      .then(close)
      .catch(complain);
  return (
    <Flyout at={at} label="Track actions" close={close}>
      <div className="trackOptions">
        <strong>{song.title}</strong>
        {playlist?.overlay &&
          occurrence != null &&
          playlist.overlay.placed.get(occurrence)?.id === song.id && (
            <button
              data-id="remove-addition"
              className="bare"
              onClick={() =>
                void saveAddition(playlist, song.id, occurrence, "remove")
                  .then(close)
                  .catch(complain)
              }
            >
              <Icon name="minus" size={14} />
              Remove local addition
            </button>
          )}
        {song.beatport && openBeatport && (
          <button
            className="bare bpItemAction"
            data-id="bp-copy-action"
            onClick={() => {
              close();
              openBeatport({ track: song.beatport!.id });
            }}
          >
            <Icon name={song.unavailable ? "update" : "disc"} size={15} />
            {song.unavailable ? "Find a local copy…" : "Beatport source…"}
          </button>
        )}
        {song.unavailable ? (
          <p className="bad">{song.unavailable}</p>
        ) : (
          <>
            {sides.map((i) => (
              <button
                key={i}
                data-load={i}
                className={"bare " + cssSide(i)}
                disabled={!can[i]}
                onClick={() => {
                  put(i, song);
                  close();
                }}
              >
                <b>{letter(i)}</b>Load on deck {letter(i)}
              </button>
            ))}
            {editSample && !song.remote && (
              <button
                className="bare"
                data-id="sample-track"
                onClick={() => {
                  editSample({ id: song.id });
                  close();
                }}
              >
                <Icon name="pads" size={14} />
                Open in sampler
              </button>
            )}
            <button
              className="bare"
              data-id="private-track"
              title="Apply this to the exact edit everywhere in your library"
              onClick={() =>
                exactId(song.id)
                  .then((id) =>
                    send("privacy", { id, private: !song.privateTrack }),
                  )
                  .then(close)
                  .catch(complain)
              }
            >
              <Icon name={song.privateTrack ? "unlock" : "lock"} />
              {song.privateTrack ? "Remove track lock" : "Keep track private"}
            </button>
            {song.privateList && <small>Also private through a playlist</small>}
            {current && occurrence != null && occurrence >= 0 && (
              <button
                data-id="remove-from-list"
                className="bare"
                onClick={() => pick(source, false)}
              >
                <Icon name="minus" size={14} />
                Remove this row
              </button>
            )}
            <small>Add to playlist</small>
            {lists.map((l) => (
              <button
                key={l.key}
                className="bare"
                data-add={l.key}
                disabled={l.ids.includes(song.id)}
                onClick={() => pick(l.key, true)}
              >
                <Icon
                  name={l.ids.includes(song.id) ? "check" : "playlist"}
                  size={14}
                />
                {l.name}
              </button>
            ))}
            <button className="bare" onClick={() => rename(song.id)}>
              <Icon name="plus" size={14} />
              New playlist…
            </button>
          </>
        )}
        {song.source && (
          <details>
            <summary>Source metadata</summary>
            <dl>
              {Object.entries(song.source.fields).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </div>
    </Flyout>
  );
}

type EditList = {
  action: "create" | "rename" | "duplicate" | "delete";
  list?: Playlist;
  id?: string;
  epoch?: number;
};
export function ListEdit({ job, close }: { job: EditList; close: () => void }) {
  const { action, list, id } = job;
  const [name, type] = useState(
    action === "duplicate" ? (list?.name ?? "") + " copy" : (list?.name ?? ""),
  );
  const [error, warn] = useState(""),
    [busy, wait] = useState(false);
  const remove = action === "delete",
    title = {
      create: "New playlist",
      rename: "Rename playlist",
      duplicate: "Copy to my playlists",
      delete: "Delete playlist",
    }[action];
  async function apply() {
    wait(true);
    try {
      const result = await send<{ copied: number; skipped: number } | null>(
        "playlist",
        {
          action,
          epoch: job.epoch,
          name,
          key: list?.key ?? "",
          id: id ? await exactId(id) : undefined,
        },
      );
      if (result?.skipped)
        complain(
          result.copied.toLocaleString() +
            " copied · " +
            result.skipped.toLocaleString() +
            " unavailable",
        );
      close();
    } catch (err) {
      warn(String(err));
      wait(false);
    }
  }
  return (
    <Pop title={title} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void apply();
        }}
      >
        {remove ? (
          <p>
            Delete “{name}” from this library? All audio files and saved cues
            stay in place.
          </p>
        ) : (
          <label>
            Playlist name
            <input
              autoFocus
              required
              data-id="playlist-name"
              maxLength={120}
              value={name}
              onChange={(e) => type(e.target.value)}
            />
          </label>
        )}
        {action === "duplicate" && (
          <p>
            {busy
              ? "Checking local files…"
              : "Only available tracks will be copied. You can edit this playlist independently."}
          </p>
        )}
        {error && <p className="bad">{error}</p>}
        <div className="line">
          <button
            type="button"
            onClick={() => {
              if (busy && job.epoch) void send("cancel_import").catch(complain);
              else close();
            }}
          >
            Cancel
          </button>
          <span className="grow" />
          <button
            disabled={busy || !name.trim()}
            data-id="save-list"
            className={remove ? "bad" : "primary"}
          >
            {remove ? "Delete" : "Save"}
          </button>
        </div>
      </form>
    </Pop>
  );
}
type SourceProps = {
  byList: Map<string, Playlist>;
  walk: Ref<WalkSources>;
  controls?: ReactNode;
  practice: Playlist[];
  lib: Library;
  folders: string[];
  source: string;
  select: (s: string) => void;
  edit: (job: EditList) => void;
  xml: () => void;
};
export const SourceTree = memo(function SourceTree({
  byList,
  walk,
  controls,
  practice,
  lib,
  source,
  select,
  edit,
  folders,
  xml,
}: SourceProps) {
  const [menu, menuAt] = useState<{ list: Playlist; at: Point }>();
  const link = lib.catalog?.linked;
  const openBeatport = useContext(OpenBeatport);
  const [find, searchLists] = useState<string | null>(null);
  const view = useSources(lib, practice, source, folders, walk, find ?? "");
  const playList = (key: string, kind: "list" | "demo" | "bpSet") => {
    const list = byList.get(key);
    if (!list) return null;
    const local = !list.overlay;
    const locked = lib.catalog?.private_lists?.includes(list.key);
    const actions = (at: Point) => {
      if (kind === "bpSet") openBeatport?.({ playlist: key });
      else if (kind === "list") menuAt({ list, at });
    };
    return (
      <div
        key={list.key}
        data-list={list.key}
        className={
          "playlistItem " +
          (list.overlay ? "linked " : "") +
          (source === list.key ? "chosen" : "") +
          (notCached(list) ? " notCached" : "")
        }
        onContextMenu={kind === "list" ? (e) => actions(here(e)) : undefined}
        onDragOver={(e) => {
          if (acceptsPlaylist(e.dataTransfer, list)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = movingRow(e.dataTransfer, list)
              ? "move"
              : "copy";
            e.currentTarget.classList.add("dropping");
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            e.currentTarget.classList.remove("dropping");
        }}
        onDrop={(e) => {
          e.currentTarget.classList.remove("dropping");
          if (!acceptsPlaylist(e.dataTransfer, list)) return;
          e.preventDefault();
          void placeTrack(e.dataTransfer, list).catch(complain);
        }}
      >
        {item(
          list.key,
          list.name,
          locked ? "lock" : local ? "playlist" : "linkedList",
          [
            kind === "list" &&
              (local
                ? "Selecta playlist. Saved in Selecta"
                : "Rekordbox playlist. Linked to your Rekordbox XML, which Selecta never changes"),
            list.note,
            list.warning,
            locked
              ? "Private · Excluded from automatic room sharing"
              : local
                ? "Drop here to add at the end"
                : "Drop to add at the end in Selecta only",
          ]
            .filter(Boolean)
            .join(" · "),
          !!list.overlay?.placed.size,
          !!list.warning && !notCached(list),
          kind === "list",
        )}

        {(kind === "list" || (kind === "bpSet" && openBeatport)) && (
          <button
            type="button"
            className="bare listDots"
            aria-label={
              (kind === "bpSet" ? "Manage " : "Options for ") + list.name
            }
            onClick={(e) => actions(here(e))}
          >
            <Icon name="dots" size={13} />
          </button>
        )}
      </div>
    );
  };
  function item(
    value: string,
    name: string,
    icon: Glyph | "BP" | "RB",
    hint?: string,
    additions = false,
    partial = false,
    described = false,
  ) {
    return (
      <button
        type="button"
        className="bare"
        data-source={value}
        key={value}
        aria-pressed={source === value}
        {...(described && hint
          ? card(name, hint)
          : { title: hint ? name + " · " + hint : name })}
        onClick={() =>
          value === "beatport" && !lib.beatport?.tracks.length && openBeatport
            ? openBeatport()
            : select(value)
        }
      >
        {icon === "BP" || icon === "RB" ? (
          <i
            className="providerBadge"
            data-provider={icon}
            aria-hidden="true"
          />
        ) : (
          <Icon name={icon} size={14} />
        )}
        <span>{name}</span>
        {additions && (
          <span className="listLocal" aria-label="Includes local additions">
            +
          </span>
        )}
        {partial && (
          <span className="listPartial" aria-label="Partly cached">
            <Icon name="warning" size={12} />
          </span>
        )}
      </button>
    );
  }
  function render(row: (typeof view.entries)[number]) {
    switch (row.kind) {
      case "branch":
        return (
          <button
            type="button"
            className={
              "bare sourceBranch " +
              (row.key === "practice" ? "practiceLists" : "")
            }
            title={row.name}
            aria-expanded={row.open}
            onClick={() => view.toggle(row.key, row.open)}
          >
            <Icon name="down" size={13} />
            <span>{row.name}</span>
          </button>
        );
      case "list":
      case "demo":
      case "bpSet":
        return playList(row.key, row.kind);
      case "beatport":
        return (
          <div
            className={
              "playlistItem " + (source === "beatport" ? "chosen" : "")
            }
          >
            {item("beatport", "Beatport", "BP")}
            {openBeatport && (
              <button
                type="button"
                className="bare listDots"
                aria-label="Open Beatport"
                onClick={() => openBeatport()}
              >
                <Icon name="dots" size={13} />
              </button>
            )}
          </div>
        );
      case "external":
        return item(
          row.key,
          providerNames[row.key],
          "library",
          lib.catalog?.collections?.[row.key]?.link.file,
        );
      case "collection":
        return item("xml", "Rekordbox", "RB", link?.file);
      case "missing":
        return item(row.key, "Unavailable", "warning");
      case "setup":
        return (
          <button className="bare" onClick={xml}>
            <i
              className="providerBadge"
              data-provider="RB"
              aria-hidden="true"
            />
            <span>Rekordbox…</span>
          </button>
        );
      case "heading":
        return <div className="listHeading">Folders</div>;
      case "local":
        return item("local", "My tracks", "song");
      case "folder":
        return item(row.key, folderName(row.key), "folder", row.key);
    }
  }
  function change(action: EditList["action"]) {
    edit({
      action,
      list: menu?.list,
      epoch:
        action === "duplicate" && menu
          ? selectedEpoch(lib, menu.list.key)
          : undefined,
    });
    menuAt(undefined);
  }
  return (
    <nav
      ref={view.viewport}
      onScroll={view.onScroll}
      className="sourceList"
      aria-label="Playlists and folders"
    >
      <div ref={view.header}>
        {item("all", "All tracks", "library")}
        {lib.demos.length > 0 && (
          <div className="practiceRow">
            {item("demo", "Demo crate", "waves")}
            {controls}
          </div>
        )}
        <div className="listHeading">
          {find === null ? (
            <>
              <span>Playlists</span>
              <button
                className="bare findLists"
                aria-label="Find playlist"
                data-hint="Find playlist"
                onClick={() => searchLists("")}
              >
                <Icon name="search" size={13} />
              </button>
            </>
          ) : (
            <>
              <input
                autoFocus
                aria-label="Search playlists"
                placeholder="Playlist"
                value={find}
                onChange={(e) => searchLists(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    searchLists(null);
                  }
                }}
              />
              <button
                className="bare"
                aria-label="Clear playlist search"
                onClick={() => searchLists(null)}
              >
                <Icon name="close" size={13} />
              </button>
            </>
          )}
          <button
            className="bare"
            data-id="new-list"
            title="Create playlist"
            aria-label="Create playlist"
            onClick={() => edit({ action: "create" })}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
      </div>
      {find?.trim() && !view.total && (
        <div className="sourceNoMatch">No playlists found</div>
      )}
      <div className="sourcesWindow" style={{ height: view.total * view.row }}>
        <div style={{ paddingTop: view.start * view.row }}>
          {view.entries.map((row) => (
            <div
              key={row.key}
              className="sourceItem"
              style={{
                height: view.row,
                paddingLeft: Math.min(5, row.depth) * 8,
              }}
            >
              {render(row)}
            </div>
          ))}
        </div>
      </div>
      {menu && (
        <Flyout
          at={menu.at}
          label="Playlist options"
          close={() => menuAt(undefined)}
        >
          <div className="trackOptions">
            <strong>{menu.list.name}</strong>
            {openBeatport &&
              menu.list.ids.some(
                (k) => songMap(lib.songs).get(k)?.beatport,
              ) && (
                <button
                  type="button"
                  className="bare"
                  data-id="bp-inspect-list"
                  onClick={() => {
                    openBeatport({ playlist: menu.list.key });
                    menuAt(undefined);
                  }}
                >
                  <Icon name="disc" size={14} />
                  Beatport tracks…
                </button>
              )}
            <button
              className="bare"
              data-id="private-list"
              onClick={() => {
                const locked = lib.catalog?.private_lists?.includes(
                  menu.list.key,
                );
                send("privacy", { key: menu.list.key, private: !locked })
                  .then(() => {
                    menuAt(undefined);
                    complain(
                      locked
                        ? "Playlist lock removed"
                        : "Private across all panes. Already shared audio stays in the room.",
                    );
                  })
                  .catch(complain);
              }}
            >
              <Icon
                name={
                  lib.catalog?.private_lists?.includes(menu.list.key)
                    ? "unlock"
                    : "lock"
                }
              />
              {lib.catalog?.private_lists?.includes(menu.list.key)
                ? "Remove playlist lock"
                : "Keep playlist private"}
            </button>
            {menu.list.key.startsWith("mine-") ? (
              <>
                <button className="bare" onClick={() => change("rename")}>
                  Rename…
                </button>
                <button className="bare bad" onClick={() => change("delete")}>
                  Delete playlist…
                </button>
              </>
            ) : (
              <button
                data-id="duplicate-list"
                className="bare"
                onClick={() => change("duplicate")}
              >
                Copy to my playlists…
              </button>
            )}
          </div>
        </Flyout>
      )}
    </nav>
  );
});
export type { EditList };
