import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { send, type Song } from "./api";
import { exactId } from "./rekordbox";
import { NoteCard } from "./note-card";
import { Icon } from "./icons";
import { noteText } from "./library-notes";

type Edit = {
  at: DOMRect;
  id: string;
  list?: string;
  row?: string;
  text: string;
  stored: string;
};
const EditNote = createContext<(edit: Edit) => void>(() => {});

// The card stays open even if scrolling or a new library snapshot unmounts
// the row. Use the same text conflict handling as the marker editor.
export function LibraryNotes({ children }: { children: ReactNode }) {
  const [edit, open] = useState<Edit>();
  // Blur saves asynchronously. A second click must not replace a draft
  // whose write may still fail and need a retry.
  const start = useCallback(
    (next: Edit) => open((current) => current ?? next),
    [],
  );
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!edit) return;
    const el = dialog.current!;
    el.show();
    const place = () => {
      const { left, top, bottom } = edit.at;
      el.style.left =
        Math.max(6, Math.min(left, innerWidth - el.offsetWidth - 6)) + "px";
      el.style.top =
        Math.max(
          6,
          bottom + el.offsetHeight + 6 <= innerHeight
            ? bottom
            : top - el.offsetHeight,
        ) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    el.querySelector("textarea")?.focus();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      el.close();
    };
  }, [edit]);
  const label = edit?.row ? "Playlist note" : "Note";
  return (
    <EditNote.Provider value={start}>
      {children}
      {edit && (
        <dialog
          ref={dialog}
          className="libraryNoteCard"
          aria-label={label}
          data-agent-secret
        >
          <NoteCard
            text={edit.text}
            label={label}
            close={() => open(undefined)}
            save={async (change) => {
              const id = await exactId(edit.id);
              const target = edit.row
                ? { list: edit.list, row: edit.row }
                : { id };
              // Imported comments and inherited playlist notes can seed the
              // draft. Only the stored override belongs in the conflict check.
              await send("cues", {
                action: "note",
                ...target,
                was: edit.stored,
                text: change.text,
              });
            }}
          />
        </dialog>
      )}
    </EditNote.Provider>
  );
}

function noteTarget(song: Song, playlist: boolean) {
  const row = playlist ? song.listRow : undefined;
  const own = playlist ? row?.note : song.notes?.track;
  const label = playlist ? "Playlist note" : "Note";
  const editable = playlist
    ? !!row
    : !(song.remote || song.away || song.unavailable);
  return { row, own, label, editable };
}

export function NoteButton({
  song,
  playlist = false,
  deck = false,
}: {
  song: Song;
  playlist?: boolean;
  deck?: boolean;
}) {
  const open = useContext(EditNote);
  const { row, own, label, editable } = noteTarget(song, playlist);
  const text = noteText(song, playlist);
  const className =
    "libraryNote" + (deck ? " comment" : "") + (own ? "" : " inherited");
  const empty = !text.trim();
  if (deck && empty && !editable) return null;
  if (!editable)
    return (
      <span className={className} data-hint-clip data-agent-secret>
        {text}
      </span>
    );
  return (
    <button
      type="button"
      className={"bare " + className + (empty ? " emptyNote" : "")}
      aria-label={empty ? (playlist ? "Set playlist note" : "Set note") : label}
      data-hint={empty && deck ? "Set note" : undefined}
      data-agent-secret
      data-hint-clip
      onClick={(e) => {
        e.stopPropagation();
        open({
          at: e.currentTarget.getBoundingClientRect(),
          id: song.id,
          list: row?.key,
          row: row?.row,
          text: empty ? "" : text,
          stored: own ?? "",
        });
      }}
    >
      {empty ? (
        deck ? (
          <>
            <Icon name="pencil" size={13} />
            <span>Set note</span>
          </>
        ) : (
          ""
        )
      ) : (
        text
      )}
    </button>
  );
}
