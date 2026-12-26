import { useVisibleSides } from "./deck-count";
import {
  openSharing,
  sharedContribute,
  sharedPreview,
  sharedDownload,
} from "./sharing";
import type { RoomSource } from "./shared-browser";
import { isComputer } from "./computer-rows";
import { addTracks } from "./track-selection";
import { OpenTags } from "./tag-review";
import { queueKey } from "./smart-load";
import { confirmAdditions } from "./playlist-duplicates";
import {
  memo,
  useEffect,
  useLayoutEffect,
  type Ref,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  songMap,
  letter,
  cssSide,
  send,
  complain,
  type Song,
  type Library,
  type DeckSlots,
  type Side,
} from "./api";
import { browserMusic } from "./browser-music";
import { recordingCopies } from "./recording-copies";
import { callBP, notCached, OpenBeatport } from "./beatport";
import { here, type Point } from "./crate";
import {
  acceptsPlaylist,
  movingRow,
  placeTrack,
  saveAddition,
} from "./track-drag";
import { withAdditions } from "./playlist-additions";
import { folderTree, type Folder } from "./folder-tree";
import { useSources, type Folds, type WalkSources } from "./source-window";
import { SourceMenu, SourcePicture, SourceRow, stepKeys } from "./source-row";
import type { Source } from "./source-sections";
import { exactId, rowSource, selectedEpoch } from "./rekordbox";
import { practiceLists } from "./demo-library";
import { columnName, columns, type Column } from "./layout";
import { links, playlistName, type Playlist } from "./music";
import { Icon, type Glyph } from "./icons";
import { OpenSampler } from "./sample-editor";
import { useContext } from "react";
import { stagePlaylist, type PlaylistReview } from "./explorer";
import { PlaylistExport } from "./playlist-export";
import { PlaylistImport, PlaylistSource } from "./playlist-import";
import { providerReference } from "./deck-drop";
import { info } from "./beatport";
import { Pop } from "./widgets";
import { hint as card } from "./deck-hints";

export const defaultFields: Column[] = ["artist", "key", "bpm", "plays"];
export const folder = (path: string) => path.replace(/[/\\][^/\\]+$/, "");
export function libraryIndex(lib: Library) {
  const copies = recordingCopies(lib.songs);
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
  const local = lib.songs.filter((t) => !builtIn.has(t.id) && !t.unavailable);
  // The website has only the folders chosen there, by name. Single files are
  // in one of their own.
  const added = browserMusic.selectaFiles
    ? local.flatMap(({ path }) => path.match(/^[^/]+(?=\/)/)?.[0] ?? [])
    : lib.catalog?.beatport?.roots;
  const tree = folderTree(
    local,
    [...new Set(added)].filter((name) => name !== "Added files"),
  );
  const byList = new Map(lists.map((l) => [l.key, l]));
  return {
    items,
    hasCopies: copies.others.length > 0,
    folders: [...new Set(local.map((t) => folder(t.path)))].sort(),
    tree,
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
      if (source === "all") return copies.rows;
      if (source === "other-copies") return copies.others;
      if (source === "local") return local;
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
        byList
          .get(source)
          ?.ids.map((id) => items.get(id))
          .filter((t): t is Song => !!t) ?? tree.pick(source)
      );
    },
  };
}

function PlaylistPicker({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const delay = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(delay.current);
  useEffect(() => cancel, []);
  useLayoutEffect(() => {
    const button = trigger.current,
      box = panel.current;
    if (!open || !button || !box) return;
    const menu = button.closest("dialog")!;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const x =
        rect.right + box.offsetWidth <= innerWidth - 6
          ? rect.right
          : rect.left - box.offsetWidth;
      box.style.left =
        Math.max(6, Math.min(x, innerWidth - box.offsetWidth - 6)) + "px";
      box.style.top =
        Math.max(6, Math.min(rect.top, innerHeight - box.offsetHeight - 6)) +
        "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    menu.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      menu.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [open]);
  function enter() {
    cancel();
    setOpen(true);
    requestAnimationFrame(() =>
      panel.current?.querySelector<HTMLElement>("input,button")?.focus(),
    );
  }
  return (
    <div
      className="playlistPicker"
      onPointerEnter={(e) => {
        cancel();
        if (e.pointerType === "mouse") setOpen(true);
      }}
      onPointerLeave={() => {
        cancel();
        delay.current = window.setTimeout(() => {
          if (!panel.current?.contains(document.activeElement)) setOpen(false);
        }, 180);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (
          open &&
          (e.key === "Escape" ||
            (e.key === "ArrowLeft" && !(e.target instanceof HTMLInputElement)))
        ) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        className="bare"
        ref={trigger}
        aria-expanded={open}
        onClick={enter}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            enter();
          }
        }}
      >
        <Icon name="playlist" size={14} />
        {label}
        <Icon name="arrow" size={13} />
      </button>
      {open && (
        <div
          role="group"
          aria-label={label}
          className="playlistSide"
          ref={panel}
        >
          {children}
        </div>
      )}
    </div>
  );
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
    // Keep transport controls reachable while a library menu is open.
    d.show();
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
  useLayoutEffect(() => {
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !dialog.current?.contains(e.target))
        close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(":modal")) {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [close]);
  return createPortal(
    <dialog
      className="libraryMenu"
      aria-label={label}
      ref={dialog}
      onCancel={close}
      onContextMenu={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      <div>{children}</div>
    </dialog>,
    document.body,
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

async function contribute(crate: RoomSource, rows: Song[]) {
  if (rows.some((t) => t.privateList || t.privateTrack))
    throw new Error("Remove private tracks from the selection first.");
  const ids: string[] = [];
  for (const row of rows) ids.push(await exactId(row.id));
  await sharedContribute(crate.owner, crate.key, ids);
}

export function TrackOptions({
  room,
  bulk,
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
  room?: Map<string, RoomSource>;
  at: Point;
  occurrence?: number;
  bulk?: Song[];
  playlist?: Playlist;
  song: Song;
  close: () => void;
  lib: Library;
  source: string;
  rename: (id: string) => void;
  put: (i: Side | undefined, t: Song) => void;
  can: DeckSlots<boolean>;
}) {
  const sides = useVisibleSides();
  const editSample = useContext(OpenSampler);
  const reviewTags = useContext(OpenTags);
  const openBeatport = useContext(OpenBeatport);
  const lists = lib.catalog?.playlists ?? [];
  const [query, search] = useState("");
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem("selecta-playlist-pins") ?? "[]",
      );
      return Array.isArray(saved)
        ? saved.filter((x) => typeof x === "string")
        : [];
    } catch {
      return [];
    }
  });
  const remote = room?.get(source);
  const contributions =
    room &&
    !(bulk ?? [song]).some(
      (t) => t.remote || t.unavailable || t.privateTrack || t.privateList,
    )
      ? [...room.values()].filter((c) => c.contribute)
      : [];
  if (isComputer(song.id))
    return (
      <Flyout at={at} label="Track actions" close={close}>
        <div className="trackOptions">
          <strong>{song.title}</strong>
          <small>
            {song.unavailable || "Copies the track here, then loads it"}
          </small>
          {!song.unavailable &&
            sides.map((i) => (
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
        </div>
      </Flyout>
    );
  if (remote)
    return (
      <Flyout at={at} label="Shared track actions" close={close}>
        <div className="trackOptions">
          <strong>{song.title}</strong>
          <small>
            {remote.title} · {remote.name}
          </small>
          {remote.preview && (
            <button
              className="bare"
              data-id="shared-preview"
              onClick={() => {
                close();
                void sharedPreview(remote.owner, song.id).catch(complain);
              }}
            >
              Preview
            </button>
          )}
          {remote.dj &&
            !song.unavailable &&
            sides.map((i) => (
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
          {remote.download && (
            <button
              className="bare"
              data-id="shared-download"
              onClick={() => {
                close();
                void sharedDownload(remote.owner, song.id).catch(complain);
              }}
            >
              Download
            </button>
          )}
          {!remote.preview && !remote.dj && !remote.download && (
            <small>Browse only</small>
          )}
        </div>
      </Flyout>
    );
  const matches = lists
    .filter((l) => l.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(
      (a, b) => Number(pins.includes(b.key)) - Number(pins.includes(a.key)),
    );
  const current = lists.find((l) => l.key === source);
  const pick = (key: string, add: boolean) => {
    close();
    if (bulk && add) {
      const list = lists.find((l) => l.key === key);
      if (list) void addTracks(list, bulk).catch(complain);
      return;
    }
    void exactId(song.id)
      .then(async (id) => {
        if (add) {
          const list = lists.find((l) => l.key === key);
          if (!list || !(await confirmAdditions(list, [id], song.id)).length)
            return;
          await send("playlist", {
            action: "place",
            key,
            id,
            allow_duplicates: list.ids.includes(id),
          });
        } else
          await send("playlist", {
            action: "remove_at",
            key,
            id,
            index: occurrence,
          });
      })
      .catch(complain);
  };
  return (
    <Flyout at={at} label="Track actions" close={close}>
      <div className="trackOptions">
        <strong>{bulk ? bulk.length + " tracks" : song.title}</strong>
        {contributions.length > 0 && (
          <PlaylistPicker label="Add to a shared playlist">
            <div className="playlistMatches">
              {contributions.map((crate) => (
                <div key={crate.source}>
                  <button
                    className="bare"
                    data-contribute={crate.source}
                    onClick={() => {
                      close();
                      void contribute(crate, bulk ?? [song]).catch(complain);
                    }}
                  >
                    <Icon name="people" size={14} />
                    <span>
                      {crate.title} · {crate.name}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </PlaylistPicker>
        )}
        {!bulk &&
          song.unavailable &&
          providerReference(song.id) &&
          !browserMusic.selectaFiles && (
            <button
              className="bare"
              onClick={() => {
                close();
                put(undefined, song);
              }}
            >
              <Icon name="folder" size={15} /> Link local audio…
            </button>
          )}
        {reviewTags &&
          !(bulk ?? [song]).some((t) => t.remote || t.unavailable) && (
            <button
              type="button"
              className="bare"
              onClick={() => {
                close();
                reviewTags([
                  ...new Map((bulk ?? [song]).map((t) => [t.id, t])).values(),
                ]);
              }}
            >
              <Icon name="text" size={14} />
              {bulk ? "Review tags" : "Edit track info…"}
            </button>
          )}
        {!song.unavailable && !song.remote && (
          <button
            type="button"
            className="bare"
            data-id="enqueue-tracks"
            onClick={() => {
              close();
              void addTracks(
                lists.find((l) => l.key === queueKey) ?? {
                  key: queueKey,
                  name: "Play queue",
                  folder: [],
                  ids: [],
                },
                bulk ?? [song],
              ).catch(complain);
            }}
          >
            <Icon name="plus" size={14} />
            Add to queue
          </button>
        )}
        {!song.unavailable && !song.remote && (
          <PlaylistPicker label="Add to playlists">
            <input
              type="search"
              placeholder="Search playlists"
              aria-label="Search playlists to add to"
              value={query}
              onChange={(e) => search(e.currentTarget.value)}
            />
            <div className="playlistMatches">
              {matches.map((l) => {
                const pinned = pins.includes(l.key);
                return (
                  <div key={l.key}>
                    <button
                      className="bare"
                      data-add={l.key}
                      onClick={() => pick(l.key, true)}
                    >
                      <Icon
                        name={l.ids.includes(song.id) ? "check" : "playlist"}
                        size={14}
                      />
                      <span>{l.name}</span>
                    </button>
                    <button
                      className="bare"
                      aria-pressed={pinned}
                      aria-label={(pinned ? "Unpin " : "Pin ") + l.name}
                      onClick={() => {
                        const next = pinned
                          ? pins.filter((k) => k !== l.key)
                          : [...pins, l.key];
                        setPins(next);
                        try {
                          localStorage.setItem(
                            "selecta-playlist-pins",
                            JSON.stringify(next),
                          );
                        } catch {
                          complain("Could not save playlist pins");
                        }
                      }}
                    >
                      <Icon name="pin" size={14} />
                    </button>
                  </div>
                );
              })}
              {!matches.length && <small>No playlists found</small>}
            </div>
            {!bulk && (
              <button className="bare" onClick={() => rename(song.id)}>
                <Icon name="plus" size={14} />
                New playlist…
              </button>
            )}
          </PlaylistPicker>
        )}
        {!bulk && (
          <>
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
            {song.beatport && /^[1-9]\d{0,9}$/.test(song.beatport.id) && (
              <button
                className="bare"
                onClick={() => {
                  const id = song.beatport!.id;
                  close();
                  if (browserMusic.selectaFiles)
                    window.open(
                      "https://www.beatport.com/track/-/" + id,
                      "_blank",
                      "noopener,noreferrer",
                    );
                  else
                    void callBP("open", { page: "store", track: id }).catch(
                      complain,
                    );
                }}
              >
                <Icon name="disc" size={14} />
                Open in Beatport
              </button>
            )}
            {song.beatport && openBeatport && (
              <button
                className="bare bpItemAction"
                data-id="bp-copy-action"
                onClick={() => {
                  close();
                  openBeatport({ track: song.beatport!.id, item: info(song) });
                }}
              >
                <Icon name={song.unavailable ? "update" : "disc"} size={15} />
                {song.unavailable ? "Find a local copy…" : "Beatport source…"}
              </button>
            )}
            {song.unavailable ? (
              <p role="status">{song.unavailable}</p>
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
                  data-hint="Applies to this edit everywhere in the library"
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
                  {song.privateTrack
                    ? "Remove track lock"
                    : "Keep track private"}
                </button>
                {song.privateList && (
                  <small>Also private through a playlist</small>
                )}
              </>
            )}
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
          </>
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
export function ListEdit({
  job,
  close,
  created,
  lists,
}: {
  job: EditList;
  created?: (key: string) => void;
  close: () => void;
  lists?: Playlist[];
}) {
  const { action, list, id } = job;
  const [name, type] = useState(() => {
    if (action === "create") return playlistName(lists);
    if (action === "duplicate") return (list?.name ?? "") + " copy";
    return list?.name ?? "";
  });
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Pop opens the native dialog after mount. Focus after that step.
    if (action === "create") {
      field.current?.focus();
      field.current?.select();
    }
  }, [action]);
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
      const result = await send<{
        copied: number;
        skipped: number;
        created?: string;
      } | null>("playlist", {
        action,
        epoch: job.epoch,
        name,
        key: list?.key ?? "",
        id: id ? await exactId(id) : undefined,
      });
      if (result?.created) created?.(result.created);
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
          if (!busy && name.trim()) void apply();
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
              ref={field}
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
const playlistDrag = "application/x-selecta-playlist";
function reorderPlaylist(key: string, anchor: string, after: boolean) {
  if (key && key !== anchor)
    void send("playlist", { action: "reorder", key, anchor, after }).catch(
      complain,
    );
}
type SourceProps = {
  room: Map<string, RoomSource>;
  id: string;
  hidden: boolean;
  hasCopies: boolean;
  byList: Map<string, Playlist>;
  walk: Ref<WalkSources>;
  controls?: ReactNode;
  practice: Playlist[];
  lib: Library;
  folders: Folder[];
  folds: Folds;
  source: string;
  select: (s: string) => void;
  edit: (job: EditList) => void;
  xml: () => void;
};
export const SourceTree = memo(function SourceTree({
  room,
  hasCopies,
  id,
  hidden,
  byList,
  walk,
  controls,
  practice,
  lib,
  source,
  select,
  edit,
  folders,
  folds,
  xml,
}: SourceProps) {
  const [review, showReview] = useState<PlaylistReview | "source" | null>(null);
  const [allAt, setAllAt] = useState<Point>();
  const [exportList, setExportList] = useState<Playlist>();
  const [menu, menuAt] = useState<{ list: Playlist; at: Point }>();
  const openBeatport = useContext(OpenBeatport);
  // Null until used. The field may show without it.
  const [find, searchLists] = useState<string | null>(null);
  const view = useSources(
    lib,
    practice,
    source,
    folders,
    walk,
    find ?? "",
    searchLists,
    room,
    folds,
  );
  const pane = Number(id.replace("sources-", ""));
  const [more, showMore] = useState<{ at: Point; sources: Source[] }>();
  const [addAt, showAdd] = useState<Point>();
  const below = (el: HTMLElement): Point => {
    const { left, bottom } = el.getBoundingClientRect();
    return { x: left, y: bottom + 2 };
  };
  const query = find?.trim();
  const marked = id + "-marked";
  // The field stays while there are enough lists to need it, or in use.
  const choosing = view.sources.length > 0;
  const showSearch = view.many || find !== null;
  const personal = lib.catalog?.playlists ?? [];
  const menuIndex = personal.findIndex((l) => l.key === menu?.list.key);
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
        draggable={key.startsWith("mine-")}
        onDragStart={(e) => {
          if (!key.startsWith("mine-")) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(playlistDrag, key);
        }}
        className={
          "playlistItem " +
          (list.overlay ? "linked " : "") +
          (source === list.key ? "chosen" : "") +
          (notCached(list) ? " notCached" : "")
        }
        onContextMenu={kind !== "demo" ? (e) => actions(here(e)) : undefined}
        onDragOver={(e) => {
          if (
            key.startsWith("mine-") &&
            e.dataTransfer.types.includes(playlistDrag)
          ) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const rect = e.currentTarget.getBoundingClientRect();
            e.currentTarget.dataset.insert =
              e.clientY >= rect.top + rect.height / 2 ? "after" : "before";
            return;
          }
          if (acceptsPlaylist(e.dataTransfer, list)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = movingRow(e.dataTransfer, list)
              ? "move"
              : "copy";
            e.currentTarget.classList.add("dropping");
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            delete e.currentTarget.dataset.insert;
            e.currentTarget.classList.remove("dropping");
          }
        }}
        onDrop={(e) => {
          e.currentTarget.classList.remove("dropping");
          delete e.currentTarget.dataset.insert;
          if (
            key.startsWith("mine-") &&
            e.dataTransfer.types.includes(playlistDrag)
          ) {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            reorderPlaylist(
              e.dataTransfer.getData(playlistDrag),
              key,
              e.clientY >= rect.top + rect.height / 2,
            );
            return;
          }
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
              !local &&
              "Linked to your Rekordbox XML. Selecta never changes it",
            list.note,
            list.warning,
            locked
              ? "Private. Not shared to rooms automatically"
              : !local && "Tracks you drop here stay in Selecta",
          ]
            .filter(Boolean)
            .join(" · "),
          !!list.overlay?.placed.size,
          !!list.warning && !notCached(list),
        )}
      </div>
    );
  };
  function item(
    value: string,
    name: string,
    icon: Glyph,
    hint?: string,
    additions = false,
    partial = false,
  ) {
    // In a search, whose it is comes with every name.
    const whose = view.whose.get(value);
    return (
      <button
        type="button"
        className="bare"
        data-source={value}
        id={query && value === view.marked ? marked : undefined}
        onContextMenu={
          value === "all" && !browserMusic.selectaFiles
            ? (e) => setAllAt(here(e))
            : undefined
        }
        aria-label={whose ? name + " · " + whose.name : name}
        key={value}
        aria-pressed={source === value}
        {...(hint || whose
          ? card(name, [whose?.name, hint].filter(Boolean).join(" · "))
          : {})}
        onClick={() =>
          value === "beatport" && !lib.beatport?.tracks.length && openBeatport
            ? openBeatport()
            : select(value)
        }
      >
        {whose ? (
          <SourcePicture source={whose.source} />
        ) : (
          <Icon name={icon} size={14} />
        )}
        <span data-hint-clip>{name}</span>
        {whose && <small className="whose">{whose.name}</small>}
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
  // The arrow opens it, the name shows its tracks.
  function branch(
    { key, name, open }: { key: string; name: string; open?: boolean },
    shown: ReactNode,
  ) {
    return (
      <div className="sourceFold">
        <button
          type="button"
          className="bare"
          data-fold={key}
          aria-label={"Contents of " + name}
          aria-expanded={open}
          disabled={open === undefined}
          onClick={() => view.toggle(key, !!open)}
        >
          <Icon name="down" size={13} />
        </button>
        {shown}
      </div>
    );
  }
  function render(row: (typeof view.entries)[number]) {
    switch (row.kind) {
      case "room": {
        const c = row.crate;
        const access = [
          c.preview && "Preview",
          c.dj && "Load on decks",
          c.download && "Download",
          c.contribute && "Add tracks",
        ]
          .filter(Boolean)
          .join(" · ");
        return item(
          row.key,
          c.title,
          "people",
          (query ? "" : c.name + " · ") + (access || "Browse only"),
        );
      }
      case "section": {
        const { source } = row;
        return (
          <button
            type="button"
            className={
              "bare sectionHead" + (row.key === view.aimed ? " aimed" : "")
            }
            data-section={source.key}
            aria-label={"Show only " + source.name}
            onClick={() => view.chooseSource(source.key)}
          >
            <SourcePicture source={source} />
            <span data-hint-clip>{source.name}</span>
            <small>{source.count?.toLocaleString()}</small>
            <Icon name="arrow" size={12} />
          </button>
        );
      }
      case "left":
        return (
          <div className="sourceLeft">
            <span data-hint-clip>{row.name} is no longer sharing</span>
          </div>
        );
      case "computer":
        return item(
          row.key,
          row.computer.name,
          "library",
          "The library of your other computer",
        );
      case "branch":
        return (
          <button
            type="button"
            className={
              "bare sourceBranch" +
              (row.key === "practice" ? " practiceLists" : "") +
              (row.key === view.aimed ? " aimed" : "")
            }
            aria-expanded={row.open}
            onClick={() => view.toggle(row.key, row.open)}
          >
            <Icon name="down" size={13} />
            <span data-hint-clip>{row.name}</span>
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
            onContextMenu={
              openBeatport
                ? (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openBeatport();
                  }
                : undefined
            }
          >
            {item("beatport", "All Beatport", "library")}
          </div>
        );
      case "external":
      case "collection":
        return item(row.key, "All " + row.name, "library");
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
        return branch(
          row,
          item(
            row.key,
            row.place ? row.name + " · " + row.place : row.name,
            "folder",
            row.key,
          ),
        );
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
  const searchButton = (
    <button
      className="bare"
      data-id={id.replace("sources", "show-list-search")}
      aria-label="Search playlists"
      data-hint="Search playlists"
      onClick={() => searchLists("")}
    >
      <Icon name="search" size={13} />
    </button>
  );
  const newButton = (
    <button
      className="bare"
      data-id="new-list"
      aria-label="Create playlist"
      data-hint="Create playlist"
      onClick={() => edit({ action: "create" })}
    >
      <Icon name="plus" size={14} />
    </button>
  );
  // In the row, import and create share one button to leave room.
  const addButton = browserMusic.selectaFiles ? (
    newButton
  ) : (
    <button
      className="bare"
      data-id="add-list"
      aria-label="Add playlist"
      aria-haspopup="dialog"
      data-hint="Create or import a playlist"
      onClick={(e) => showAdd(below(e.currentTarget))}
    >
      <Icon name="plus" size={14} />
    </button>
  );
  const heading = (
    <div className="listHeading">
      <span>Playlists</span>
      {!browserMusic.selectaFiles && (
        <button
          className="bare importLists"
          aria-label="Import playlist"
          data-hint="Import from a file or SoundCloud"
          onClick={() => showReview("source")}
        >
          <Icon name="update" size={14} />
        </button>
      )}
      {!showSearch && searchButton}
      {newButton}
    </div>
  );
  const searchField = (
    <div className="listSearch">
      <Icon name="search" size={12} />
      <input
        autoFocus={find !== null}
        role="searchbox"
        data-id={id.replace("sources", "list-search")}
        aria-label="Search playlists"
        aria-controls={id}
        aria-activedescendant={query && view.marked ? marked : undefined}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Enter Escape"
        placeholder="Search playlists"
        autoComplete="off"
        spellCheck={false}
        value={find ?? ""}
        onChange={(e) => searchLists(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (choosing && !find) stepKeys(e, view.stepSource);
          // Nothing typed here may reach the decks. Without text, Escape
          // leaves the field like any other.
          if (e.key === "Escape") {
            if (find) e.stopPropagation();
            if (find !== null) searchLists(null);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            if (query) view.mark(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (query && view.marked && !e.repeat) select(view.marked);
          }
        }}
      />
      {find && (
        <button
          className="bare"
          aria-label="Clear playlist search"
          onClick={() => searchLists(null)}
        >
          <Icon name="close" size={12} />
        </button>
      )}
      {/* The typed name needs the room more. */}
      {choosing && !find && addButton}
      <span className="sr" role="status">
        {query &&
          view.hits.toLocaleString() +
            (view.hits === 1 ? " playlist" : " playlists")}
      </span>
    </div>
  );
  return (
    <nav
      ref={view.viewport}
      onScroll={view.onScroll}
      id={id}
      data-point={hidden ? undefined : id}
      inert={hidden}
      onDragOverCapture={(e) => {
        if (
          !browserMusic.selectaFiles &&
          e.dataTransfer.types.includes("Files")
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDropCapture={(e) => {
        if (browserMusic.selectaFiles) return;
        const files = Array.from(e.dataTransfer.files);
        if (!files.some((f) => /\.(selecta|xml|m3u8?)$/i.test(f.name))) return;
        e.preventDefault();
        e.stopPropagation();
        delete document.body.dataset.dropFiles;
        void stagePlaylist(files).then(showReview).catch(complain);
      }}
      onPointerDown={view.letGo}
      className="sourceList"
      aria-label="Playlists and folders"
    >
      <div ref={view.header}>
        {item("all", "All tracks", "library")}
        {item(
          "recommended",
          "Recommended",
          "smartSnap",
          "Matches your loaded tracks, marked mixes, key and tempo",
        )}
        {hasCopies &&
          item(
            "other-copies",
            "Other copies",
            "library",
            "Alternate files for recordings in All tracks",
          )}
        {lib.demos.length > 0 && (
          <div className="practiceRow">
            {item("demo", "Demo crate", "waves")}
            {controls}
          </div>
        )}
      </div>
      <div className="sourceBar" ref={view.bar}>
        {choosing ? (
          <div className="sourceLine">
            <SourceRow
              pane={pane}
              sources={view.sources}
              chosen={view.chosen}
              choose={view.chooseSource}
              step={view.stepSource}
              more={(el, sources) => showMore({ at: below(el), sources })}
            />
            {!showSearch && (
              <span className="sourceTools">
                {searchButton}
                {addButton}
              </span>
            )}
          </div>
        ) : (
          heading
        )}
        {showSearch && searchField}
        <span className="sr" role="status">
          {view.left && view.left + " is no longer sharing"}
        </span>
      </div>
      {exportList && (
        <PlaylistExport
          list={exportList}
          copy={
            exportList.originIds && exportList.ids.some((id) => rowSource(id))
              ? () => {
                  setExportList(undefined);
                  edit({
                    action: "duplicate",
                    list: exportList,
                    epoch: selectedEpoch(lib, exportList.key),
                  });
                }
              : undefined
          }
          close={() => setExportList(undefined)}
        />
      )}
      {review === "source" ? (
        <PlaylistSource close={() => showReview(null)} preview={showReview} />
      ) : (
        review && (
          <PlaylistImport
            review={review}
            close={() => showReview(null)}
            imported={(key) => {
              searchLists(null);
              select(key);
            }}
          />
        )
      )}
      {query && !view.total && (
        <div className="sourceNoMatch">No playlists found</div>
      )}
      <div
        className="sourcesWindow"
        style={{ height: view.total * view.row, minHeight: view.least }}
      >
        <div style={{ paddingTop: view.start * view.row }}>
          {view.entries.map((row) => (
            <div
              key={row.key}
              className={
                "sourceItem" +
                (query && row.key === view.marked ? " marked" : "")
              }
              style={{
                height: view.row,
                paddingLeft: Math.min(6, row.depth) * 8,
              }}
            >
              {render(row)}
            </div>
          ))}
        </div>
      </div>
      {allAt && (
        <Flyout
          at={allAt}
          label="Library options"
          close={() => setAllAt(undefined)}
        >
          <div className="trackOptions">
            <strong>All tracks</strong>
            <button
              className="bare"
              data-id="share-library"
              onClick={() => {
                setAllAt(undefined);
                openSharing("all");
              }}
            >
              <Icon name="people" size={14} />
              Share…
            </button>
          </div>
        </Flyout>
      )}
      {more && (
        <Flyout
          at={more.at}
          label="More playlist sources"
          close={() => showMore(undefined)}
        >
          <SourceMenu
            pane={pane}
            sources={more.sources}
            choose={(key) => {
              showMore(undefined);
              view.chooseSource(key);
            }}
          />
        </Flyout>
      )}
      {addAt && (
        <Flyout
          at={addAt}
          label="Add playlist"
          close={() => showAdd(undefined)}
        >
          <div className="trackOptions">
            <button
              className="bare"
              data-id="new-list"
              onClick={() => {
                showAdd(undefined);
                edit({ action: "create" });
              }}
            >
              <Icon name="plus" size={14} />
              New playlist…
            </button>
            <button
              className="bare"
              data-id="import-list"
              onClick={() => {
                showAdd(undefined);
                showReview("source");
              }}
            >
              <Icon name="update" size={14} />
              Import playlist…
            </button>
          </div>
        </Flyout>
      )}
      {menu && (
        <Flyout
          at={menu.at}
          label="Playlist options"
          close={() => menuAt(undefined)}
        >
          <div className="trackOptions">
            <strong>{menu.list.name}</strong>
            {!browserMusic.selectaFiles && (
              <button
                className="bare"
                data-id="export-playlist"
                disabled={!menu.list.ids.length}
                onClick={() => {
                  menuAt(undefined);
                  setExportList(menu.list);
                }}
              >
                <Icon name="export" size={14} />
                Export playlist…
              </button>
            )}
            {!browserMusic.selectaFiles &&
              !lib.catalog?.private_lists?.includes(menu.list.key) && (
                <button
                  className="bare"
                  data-id="share-list"
                  onClick={() => {
                    menuAt(undefined);
                    openSharing(menu.list.key);
                  }}
                >
                  <Icon name="people" size={14} />
                  Share…
                </button>
              )}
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
                {[-1, 1].map((step) => {
                  const neighbor = personal[menuIndex + step];
                  return (
                    <button
                      key={step}
                      className="bare"
                      disabled={menuIndex < 0 || !neighbor}
                      onClick={() => {
                        reorderPlaylist(menu.list.key, neighbor.key, step > 0);
                        menuAt(undefined);
                      }}
                    >
                      {step < 0 ? "Move up" : "Move down"}
                    </button>
                  );
                })}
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
