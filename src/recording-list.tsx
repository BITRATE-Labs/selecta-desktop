import {
  memo,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Empty } from "./empty";
import { timeLabel, type Library, type Song, type Take } from "./api";
import { songMap } from "./library-data";
import { recordingClock } from "./mix-labels";
import { here, type Point } from "./crate";
import { Flyout } from "./library-menus";
import { displayTitle, takeTitle, TitleInput } from "./recording-title";
import type { Saved } from "./set-history";
import { Icon } from "./icons";
import "./recording-list.css";

export type View = "All" | "Sets";
export type Labels = ReadonlyMap<string, Saved>;
export type Actions = {
  review: (name: string) => void;
  tracks: (name: string) => void;
  clip: (name: string, at?: number) => void;
  soundcloud: (take: Take) => void;
  mark: (take: Take, set: boolean) => void;
  reveal: (name: string) => void;
  wav: (name: string) => void;
};
type Row = { take: Take; label?: Saved };

const native = "__TAURI_INTERNALS__" in window;
const started = (r: Take) => r.info.started || Number(r.name.split("-")[1]);
export const length = (frames: number) =>
  recordingClock(frames).replace(/^0/, "");

export function labelFor(labels: Labels, r: Take) {
  const row = labels.get(r.name);
  return row?.frames === r.info.frames &&
    (row.started == null ||
      r.info.started == null ||
      row.started === r.info.started)
    ? row
    : undefined;
}
export const inSets = (label?: Saved) => label?.set === true;

function byDay(rows: Row[]) {
  const year = new Date().getFullYear();
  const days: { name: string; rows: Row[] }[] = [];
  for (const row of rows) {
    const at = new Date(started(row.take));
    const name = isNaN(+at)
      ? "Example"
      : at.toLocaleDateString([], {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: at.getFullYear() === year ? undefined : "numeric",
        });
    if (days.at(-1)?.name === name) days.at(-1)!.rows.push(row);
    else days.push({ name, rows: [row] });
  }
  return days;
}

// What opening this recording means depends on what was saved with it.
function mainAction({ name, info }: Take, actions: Actions) {
  if (info.replay)
    return {
      id: "open-" + name,
      label: "Review",
      run: () => actions.review(name),
    };
  if (info.wav && info.actor !== null)
    return {
      id: "tracks-" + name,
      label: "Review",
      run: () => actions.tracks(name),
    };
  if (info.wav)
    return {
      id: "audio-" + name,
      label: "Clip",
      run: () => actions.clip(name),
    };
}
const markable = ({ info }: Take) =>
  native && info.actor !== null && info.frames > 0;

function heard(ids: string[], songs: ReadonlyMap<string, Song>) {
  const titles = [];
  for (const id of new Set(ids)) {
    const title = songs.get(id)?.title;
    if (title) titles.push(title);
    // More would never fit in the row.
    if (titles.length === 6) break;
  }
  return titles.join(", ");
}

function RecordingRow({
  row: { take, label },
  songs,
  actions,
  current,
  renaming,
  renamed,
  busy,
  opened,
  menu,
}: {
  row: Row;
  songs: ReadonlyMap<string, Song>;
  actions: Actions;
  current: boolean;
  renaming: boolean;
  renamed: () => void;
  busy: boolean;
  opened: boolean;
  menu: (take: Take, at: Point) => void;
}) {
  const { name, info, flags } = take;
  const title = takeTitle(take);
  const tracks = label?.tracks ? heard(label.tracks, songs) : "";
  const count = new Set(label?.tracks).size;
  const main = mainAction(take, actions);
  const set = label?.set;
  const tab = current ? 0 : -1;
  const spoken = [title, timeLabel(name, info.started), length(info.frames)]
    .filter(Boolean)
    .join(", ");
  return (
    <li
      className="recordingRow"
      data-recording={name}
      data-open={opened || undefined}
      onContextMenu={(e) => menu(take, here(e))}
    >
      <time>
        {isNaN(started(take))
          ? ""
          : new Date(started(take)).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
      </time>
      {renaming ? (
        <TitleInput take={take} done={renamed} />
      ) : (
        <div className="recordingName">
          <button
            type="button"
            className="bare openRecording"
            data-id={main?.id}
            data-column="open"
            tabIndex={tab}
            aria-label={(main?.label ?? "No playable audio") + ": " + spoken}
            aria-description={tracks || undefined}
            aria-disabled={!main}
            onClick={main?.run}
          >
            {title && <b dir="auto">{title}</b>}
            {info.incomplete ? (
              <span className="partial">{info.incomplete}</span>
            ) : (
              (tracks || !title) && (
                <span className={title || !tracks ? "quiet" : ""}>
                  {tracks || "Unnamed"}
                </span>
              )
            )}
          </button>
          {take.favorite != null && <span aria-hidden="true">★</span>}
          {!!flags?.length && (
            <span className="recordingFlags">
              <Icon name="checkpoint" size={12} fill />
              {flags.length}
            </span>
          )}
          <span className="openHint" aria-hidden="true">
            {main?.label ?? "No playable audio"}
          </span>
        </div>
      )}
      <span className="recordingRoom">
        {info.actor && info.actor !== "solo" ? "Room" : ""}
      </span>
      <span className="recordingTracks">{count || ""}</span>
      <span className="recordingLength">{length(info.frames)}</span>
      {markable(take) ? (
        <button
          type="button"
          className="bare setMark"
          data-id={"mark-" + name}
          data-column="set"
          data-set={set || undefined}
          tabIndex={tab}
          aria-label={set === "possible" ? "Possible set" : "Set"}
          aria-pressed={set === true}
          data-hint={
            set === true
              ? "Remove from Sets"
              : set
                ? "Possible set"
                : "Mark as set"
          }
          disabled={busy}
          onClick={() => actions.mark(take, set !== true)}
        >
          <i>{set === true && <Icon name="check" size={11} />}</i>
        </button>
      ) : (
        <span />
      )}
      <button
        type="button"
        className="bare"
        data-id={"more-" + name}
        data-column="more"
        tabIndex={tab}
        aria-label="More options"
        aria-haspopup="dialog"
        onClick={(e) => menu(take, here(e))}
      >
        <Icon name="dots" size={16} />
      </button>
    </li>
  );
}

function RecordingMenu({
  take,
  at,
  set,
  actions,
  rename,
  close,
}: {
  take: Take;
  at: Point & { parent: HTMLDialogElement | null };
  set: boolean;
  actions: Actions;
  rename: () => void;
  close: () => void;
}) {
  const { name, info, flags } = take;
  const main = mainAction(take, actions);
  const item = (
    id: string,
    icon: Parameters<typeof Icon>[0]["name"],
    text: ReactNode,
    run: () => void,
    first = false,
  ) => (
    <button
      type="button"
      className="bare"
      key={id}
      data-id={id}
      data-agent-secret={id.startsWith("soundcloud-") ? "" : undefined}
      autoFocus={first}
      onClick={() => {
        close();
        run();
      }}
    >
      <Icon name={icon} size={14} />
      {text}
    </button>
  );
  return (
    <Flyout at={at} label="Recording" close={close} parent={at.parent}>
      <div
        className="trackOptions"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          e.stopPropagation();
          const items = [...e.currentTarget.querySelectorAll("button")];
          const step = e.key === "ArrowDown" ? 1 : -1;
          const next = items.indexOf(e.target as HTMLButtonElement) + step;
          items.at(next % items.length)?.focus();
        }}
      >
        <strong>{displayTitle(take)}</strong>
        {main &&
          main.label === "Review" &&
          item("menu-review", "play", "Review", main.run, true)}
        {item("rename-" + name, "pencil", "Rename", rename, !main)}
        {info.wav &&
          item("clip-" + name, "cut", "Clip", () => actions.clip(name))}
        {info.wav &&
          flags?.map((frame) =>
            item(
              "flag-clip-" + frame,
              "checkpoint",
              "Clip at " + length(frame),
              () => actions.clip(name, frame),
            ),
          )}
        {!info.incomplete &&
          markable(take) &&
          item("soundcloud-" + name, "cloud", "SoundCloud", () =>
            actions.soundcloud(take),
          )}
        {markable(take) &&
          item(
            "menu-set",
            set ? "remove" : "check",
            set ? "Remove from Sets" : "Mark as set",
            () => actions.mark(take, !set),
          )}
        {native &&
          info.wav &&
          item("wav-" + name, "export", "Save WAV", () => actions.wav(name))}
        {native &&
          item("reveal-" + name, "folder", "Show in File Explorer", () =>
            actions.reveal(name),
          )}
      </div>
    </Flyout>
  );
}

// Up and Down stay in the same column. Home and End go to the ends.
function moveRow(e: KeyboardEvent<HTMLElement>) {
  const at = e.target as HTMLElement;
  const column = at.dataset.column;
  if (!column) return;
  const all = [
    ...e.currentTarget.querySelectorAll<HTMLElement>("[data-recording]"),
  ];
  const i = all.findIndex((row) => row.contains(at));
  const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: all.length - 1 }[
    e.key
  ];
  if (to === undefined) return;
  e.preventDefault();
  const next = all[to];
  (
    next?.querySelector<HTMLElement>(`[data-column="${column}"]`) ??
    next?.querySelector<HTMLElement>("[data-column]")
  )?.focus();
}

export const RecordingList = memo(function RecordingList({
  rows,
  labels,
  songs,
  view,
  busy,
  actions,
}: {
  rows: Take[];
  labels: Labels;
  songs: Library["songs"];
  view: View;
  busy?: string;
  actions: Actions;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string>();
  const [renaming, rename] = useState<string>();
  const [menu, open] = useState<{
    take: Take;
    at: Parameters<typeof RecordingMenu>[0]["at"];
  }>();
  const days = useMemo(() => {
    const shown = rows
      .map((take) => ({ take, label: labelFor(labels, take) }))
      .filter((row) => view === "All" || row.label?.set);
    // The demo has no date and comes last.
    shown.sort((a, b) => (started(b.take) || 0) - (started(a.take) || 0));
    return byDay(shown);
  }, [rows, labels, view]);
  const map = songMap(songs);
  const first = days[0]?.rows[0].take.name;
  const shown = days.some((d) => d.rows.some((r) => r.take.name === current))
    ? current
    : first;
  if (!first)
    return (
      <Empty
        icon="takes"
        name={view === "Sets" ? "No sets yet" : "No recordings yet"}
      />
    );
  function renamed() {
    const name = renaming;
    rename(undefined);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(
          `[data-recording="${name}"] [data-column="open"]`,
        )
        ?.focus(),
    );
  }
  return (
    <div
      className="recordingList"
      ref={list}
      onKeyDown={moveRow}
      onFocus={(e) =>
        setCurrent(
          e.target.closest<HTMLElement>("[data-recording]")?.dataset.recording,
        )
      }
    >
      <div className="recordingHead" aria-hidden="true">
        <span>Time</span>
        <span>Recording</span>
        <span />
        <span>Tracks</span>
        <span>Length</span>
        <span>Set</span>
      </div>
      {days.map((day) => (
        <section key={day.name} aria-label={day.name}>
          <h3>{day.name}</h3>
          <ul>
            {day.rows.map((row) => (
              <RecordingRow
                key={row.take.name}
                row={row}
                songs={map}
                actions={actions}
                current={row.take.name === shown}
                renaming={row.take.name === renaming}
                renamed={renamed}
                busy={busy === row.take.name}
                opened={menu?.take.name === row.take.name}
                menu={(take, at) => {
                  setCurrent(take.name);
                  open({
                    take,
                    at: { ...at, parent: list.current!.closest("dialog") },
                  });
                }}
              />
            ))}
          </ul>
        </section>
      ))}
      {menu && (
        <RecordingMenu
          {...menu}
          set={inSets(labelFor(labels, menu.take))}
          actions={actions}
          rename={() => rename(menu.take.name)}
          close={() => open(undefined)}
        />
      )}
    </div>
  );
});
