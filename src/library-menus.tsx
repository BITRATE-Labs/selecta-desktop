import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { send, complain } from "./api";
import type { Point } from "./crate";
import type { PlaylistGroup } from "./library-notes";
import { exactId } from "./rekordbox";
import { columnGroups, columnName, columns, type Column } from "./layout";
import { playlistName, type Playlist } from "./music";
import { Icon } from "./icons";
import { Pop } from "./widgets";

export function PlaylistPicker({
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
export function Flyout({
  at,
  label,
  close,
  parent,
  children,
}: {
  at: Point;
  label: string;
  close: () => void;
  parent?: HTMLElement | null;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = dialog.current!;
    // The colors of the decks are on the desk, and this opens outside it.
    const desk = document.querySelector("main")?.style;
    for (const name of desk ?? [])
      if (/^--[a-h]\b/.test(name))
        d.style.setProperty(name, desk!.getPropertyValue(name));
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
      if (
        e.key === "Escape" &&
        (parent?.matches(":modal") || !document.querySelector(":modal"))
      ) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [close, parent]);
  return createPortal(
    <dialog
      className="libraryMenu"
      aria-label={label}
      tabIndex={-1}
      ref={dialog}
      onCancel={close}
      onContextMenu={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      <div>{children}</div>
    </dialog>,
    parent ?? document.body,
  );
}

export function Columns({
  at,
  fields,
  automatic,
  numbers,
  choose,
  close,
  ordered,
  playlistNotes,
  resetSort,
}: {
  at: Point;
  fields: Column[];
  automatic: boolean;
  numbers: boolean;
  choose: (c?: Column[], numbers?: boolean) => void;
  close: () => void;
  ordered: boolean;
  playlistNotes: boolean;
  resetSort: () => void;
}) {
  return (
    <Flyout at={at} label="Choose columns" close={close}>
      <div className="line">
        <strong>Columns for this pane</strong>
        <span className="grow" />
        <label
          className="check"
          data-hint="Show more columns as the pane gets wider"
        >
          <input
            data-id="fit-columns"
            type="checkbox"
            checked={automatic}
            onChange={() =>
              automatic ? choose([...fields], numbers) : choose()
            }
          />
          Fit to width
        </label>
      </div>
      {Object.entries(columnGroups).map(([name, group]) => (
        <div key={name} role="group" aria-label={name} className="fieldChoices">
          <small>{name}</small>
          {name === "Track" && (
            <label className="check">
              <input
                type="checkbox"
                data-id="field-order"
                checked={numbers}
                onChange={() => choose(fields, !numbers)}
              />
              # Position
            </label>
          )}
          {group
            .filter((k) => playlistNotes || k !== "playlistNote")
            .map((k) => (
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
      ))}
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

export type EditList = {
  action:
    | "create"
    | "rename"
    | "duplicate"
    | "delete"
    | "folder_new"
    | "folder_name"
    | "folder_delete";
  list?: Playlist;
  group?: PlaylistGroup;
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
  const folder = action.startsWith("folder_");
  const [name, type] = useState(() => {
    if (action === "create") return playlistName(lists);
    if (action === "duplicate") return (list?.name ?? "") + " copy";
    return job.group?.name ?? list?.name ?? "";
  });
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Pop opens the native dialog after mount. Focus after that step.
    if (action === "create" || folder) {
      field.current?.focus();
      field.current?.select();
    }
  }, [action, folder]);
  const [error, warn] = useState(""),
    [busy, wait] = useState(false);
  const remove = action === "delete" || action === "folder_delete",
    title = {
      create: "New playlist",
      rename: "Rename playlist",
      duplicate: "Copy to my playlists",
      delete: "Delete playlist",
      folder_new: "New folder",
      folder_name: "Rename folder",
      folder_delete: "Delete folder",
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
        key: job.group?.key ?? list?.key ?? "",
        id: id ? await exactId(id) : undefined,
      });
      if (result?.created && !folder) created?.(result.created);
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
            Delete “{name}”?
            {folder && " Its playlists will stay in My playlists."}
          </p>
        ) : (
          <label>
            {folder ? "Folder name" : "Playlist name"}
            <input
              ref={field}
              autoFocus
              required
              data-id={folder ? "folder-name" : "playlist-name"}
              maxLength={120}
              value={name}
              onChange={(e) => type(e.target.value)}
            />
          </label>
        )}
        {action === "duplicate" && busy && <p>Checking…</p>}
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
