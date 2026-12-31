import { creditOf } from "./display-credits";
import { Empty } from "./empty";
import { useVisibleSides } from "./deck-count";
import {
  selectedPad,
  SampleActions,
  SampleRack,
  type PadAction,
} from "./sample-rack";
import { exactId } from "./rekordbox";
import { useHidden } from "./use-hidden";
import { createContext, useEffect, useMemo, useRef, useState } from "react";
import {
  cssSide,
  send,
  letter,
  type Snapshot,
  type Library,
  type SamplePad,
  type SampleCut,
  type Side,
} from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import {
  initialRange,
  SampleGrid,
  type Sound,
  type Range,
} from "./sample-grid";
import { padLabel, editableLabel } from "./sample-name";
import "./sampler.css";

export type SampleStart = {
  deck?: Side;
  id?: string;
  at?: number;
  pad?: number;
  range?: Pick<Range, "start" | "end">;
  name?: string;
  marker?: string;
};
export const OpenSampler = createContext<
  ((intent: SampleStart) => void) | null
>(null);
type Draft = {
  track: Sound;
  range: Range;
  fromDeck?: Side;
  link?: { marker: string; name: string; start: number; end: number };
};
type Props = {
  s: Snapshot;
  lib: Library;
  initial: SampleStart;
  close: () => void;
};

function Search({
  lib,
  choose,
}: {
  lib: Library;
  choose: (id: string) => void;
}) {
  const [word, type] = useState("");
  const [search, show] = useState(false);
  const hidden = useHidden(lib);
  const songs = useMemo(() => {
    const q = word.toLowerCase().trim();
    const found = [];
    for (const song of lib.songs) {
      if (
        !song.unavailable &&
        !song.remote &&
        !hidden.has(song) &&
        (!q || (song.title + " " + song.artist).toLowerCase().includes(q))
      )
        found.push(song);
      if (found.length === 8) break;
    }
    return found;
  }, [lib.songs, word, hidden]);
  return (
    <div
      className="cutFind"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) show(false);
      }}
    >
      <Icon name="search" size={15} />
      <input
        aria-label="Find a sample source"
        placeholder="Search your tracks"
        data-id="sample-search"
        value={word}
        onFocus={() => show(true)}
        onClick={() => show(true)}
        onChange={(e) => {
          show(true);
          type(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && search) {
            e.preventDefault();
            show(false);
          }
          if (e.key === "Enter" && songs.length) {
            show(false);
            type("");
            choose(songs[0].id);
          }
        }}
      />
      {search && (
        <div className="cutMatches">
          {songs.map((t) => (
            <button
              className="bare"
              key={t.id}
              onClick={() => {
                show(false);
                type("");
                choose(t.id);
              }}
            >
              <strong>{creditOf(t).title}</strong>
              <small>{creditOf(t).artist}</small>
            </button>
          ))}
          {!songs.length && <Empty small icon="search" name="No matches" />}
        </div>
      )}
    </div>
  );
}

function sourceDraft(
  track: Sound,
  limit: number,
  at?: number,
  saved?: SamplePad,
  fromDeck?: Side,
  start?: SampleStart,
) {
  const range = saved?.cut ?? start?.range;
  const key = saved?.marker ?? start?.marker;
  const named = saved?.name || start?.name;
  const label =
    (named && editableLabel(named.trim(), limit).trim()) ||
    padLabel(track.title, limit);
  const draft: Draft = {
    track,
    fromDeck,
    range: initialRange(track, at, range),
    link: key && range ? { marker: key, name: label, ...range } : undefined,
  };
  return { draft, label };
}

function currentCut(draft: Draft | undefined, name: string, room: boolean) {
  const length = draft ? draft.range.end - draft.range.start : 0;
  const tooLong = !!draft && length > draft.track.limit;
  const cut = draft
    ? { source: draft.track.id, start: draft.range.start, end: draft.range.end }
    : undefined;
  const marker =
    !room &&
    draft?.link &&
    draft.link.name === name.trim() &&
    draft.link.start === cut?.start &&
    draft.link.end === cut.end
      ? draft.link.marker
      : undefined;
  return { cut, marker, tooLong };
}

function confirmed(
  next: SamplePad | undefined,
  clear: boolean,
  name: string,
  cut?: SampleCut,
) {
  if (clear) return !next;
  return (
    !!next &&
    next.name === name.trim() &&
    next.cut.source === cut?.source &&
    next.cut.start === cut.start &&
    next.cut.end === cut.end
  );
}

function CutPanel({
  draft,
  id,
  position,
  change,
}: {
  draft: Draft;
  id: number;
  position?: number | null;
  change: (to: Range) => void;
}) {
  return (
    <section className="cutPanel">
      <header>
        <div>
          {draft.fromDeck != null && (
            <span className={"cutOrigin " + cssSide(draft.fromDeck)}>
              Deck {letter(draft.fromDeck)}
            </span>
          )}
          <strong data-id="cut-title">{creditOf(draft.track).title}</strong>
          <span>{creditOf(draft.track).artist}</span>
        </div>
        {draft.track.private && (
          <span className="privateSample">
            <Icon name="lock" size={13} /> Private
          </span>
        )}
        {draft.track.beatgrid !== false && (
          <span>{Number(draft.track.marks.bpm.toFixed(2))} BPM</span>
        )}
      </header>
      <SampleGrid
        key={id}
        track={draft.track}
        range={draft.range}
        update={change}
        position={position}
      />
    </section>
  );
}

export function SampleEditor({ s, lib, initial, close }: Props) {
  const sides = useVisibleSides();
  const deck = initial.deck ?? 0;
  const [index, select] = useState(initial.pad ?? s.pads.pages[deck] * 8);
  const target = selectedPad(s, index);
  const { slots, room, page, assigned, preview } = target;
  const [draft, edit] = useState<Draft>();
  const [name, rename] = useState("");
  const [loading, wait] = useState(false);
  const [readingDeck, readDeck] = useState<Side>();
  const [error, warn] = useState("");
  const [confirm, approve] = useState(false);
  const [pending, submit] = useState(false);
  const [feedback, report] = useState("");
  const ticket = useRef(0);
  const { cut, marker, tooLong } = currentCut(draft, name, room);
  const status = useRef({ slots, room });
  status.current = { slots, room };
  const source = useRef(0);
  const sourceTitles = useMemo(
    () =>
      new Map(
        lib.songs
          .filter((t) => !t.unavailable && !t.remote)
          .map((t) => [t.id, t.title]),
      ),
    [lib.songs],
  );
  const stop = () => void send("sample_stop").catch(() => {});
  const open = async (
    id?: string,
    at?: number,
    saved?: SamplePad,
    fromDeck?: Side,
    start?: SampleStart,
  ) => {
    const current = ++ticket.current;
    readDeck(fromDeck);
    wait(true);
    warn("");
    report("");
    stop();
    approve(false);
    try {
      const sound = await send<(Sound & { has_grid: boolean }) | null>(
        "sample_open",
        id ? { id: await exactId(id) } : { file: true },
      );
      if (current !== ticket.current || !sound) return;
      const track = sound.has_grid ? sound : { ...sound, beatgrid: false };
      source.current++;
      const { draft, label } = sourceDraft(
        track,
        target.nameLimit,
        at,
        saved,
        fromDeck,
        start,
      );
      edit(draft);
      rename(label);
    } catch (e) {
      if (current === ticket.current) {
        warn(String(e));
        edit(undefined);
      }
    } finally {
      if (current === ticket.current) wait(false);
    }
  };
  const invalidate = () => {
    ticket.current += 1;
    void send("sample_stop", { close: true }).catch(() => {});
  };
  useEffect(() => {
    const saved =
      initial.pad != null
        ? status.current.slots.find((p) => p.index === initial.pad)
        : undefined;
    if (initial.range && initial.id)
      void open(initial.id, initial.at, undefined, initial.deck, initial);
    else if (saved && sourceTitles.has(saved.cut.source))
      void open(saved.cut.source, undefined, saved);
    else if (initial.id && sourceTitles.has(initial.id))
      void open(initial.id, initial.at, undefined, initial.deck, initial);
    return invalidate;
    // Opening here follows the track under the pointer once. Movement on
    // a deck never changes an edit that is already in progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function change(to: Range) {
    if (!draft) return;
    if (to.start !== draft.range.start || to.end !== draft.range.end) {
      if (preview) stop();
      report("");
      approve(false);
    }
    edit({ ...draft, range: to });
  }
  const pick = (n: number) => {
    select(n);
    approve(false);
    report("");
    warn("");
  };
  const play = async () => {
    if (preview) {
      stop();
      return;
    }
    try {
      warn("");
      await send("sample_listen", { cut, separate: s.audio.separate });
    } catch (e) {
      warn(String(e));
    }
  };

  async function unlink() {
    if (!assigned?.marker || room) return;
    await send("sample_edit", {
      index,
      cut: assigned.cut,
      unlink: assigned.marker,
    });
    edit((current) =>
      current?.link?.marker === assigned.marker &&
      current?.track.id === assigned.cut.source
        ? { ...current, link: undefined }
        : current,
    );
    report("Pad unlinked");
  }

  async function write(clear: boolean, tag: number) {
    await send("sample_edit", {
      index,
      cut,
      name: name.trim(),
      marker,
      room,
      clear,
      previous: assigned?.key ?? null,
      confirm,
    });
    if (room) {
      // Acknowledgement of a local button press says nothing about
      // the shared pad. Wait for this exact assignment in room state.
      const since = Date.now();
      for (;;) {
        if (ticket.current !== tag) return;
        const next = status.current.slots.find((p) => p.index === index);
        if (confirmed(next, clear, name, cut)) break;
        if (!status.current.room || Date.now() - since > 4500)
          throw Error(
            "The room hasn’t confirmed that change. Check the pad and your deck before trying again.",
          );
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    }
    await send("bank", { side: deck, bank: "sampler", page });
    report(
      clear
        ? "Pad cleared"
        : (room ? "Shared on pad " : "Saved to pad ") + (index + 1),
    );
    approve(false);
  }

  const save = async (action: PadAction = "save") => {
    const clear = action === "clear";
    if (action === "save" && !cut) return;
    // An earlier save or error must not hide what the next press will share.
    warn("");
    report("");
    if (room && !clear && draft?.track.private && !confirm) {
      approve(true);
      return;
    }
    submit(true);
    stop();
    const tag = ticket.current;
    try {
      if (action === "unlink") await unlink();
      else await write(clear, tag);
    } catch (e) {
      warn(String(e));
    } finally {
      submit(false);
    }
  };
  return (
    <Pop
      title="Sampler"
      dismissal="explicit"
      close={close}
      heading={
        <h2 className="cutHeading">
          <Icon name="pads" size={20} />
          Sampler
        </h2>
      }
    >
      <div className="sampleEditor">
        <div className="cutSource">
          <Search lib={lib} choose={(id) => void open(id)} />
          <button onClick={() => void open()} data-id="sample-file">
            <Icon name="folder" size={16} />
            Open file
          </button>
          <span className="cutFrom">From deck</span>
          {sides.map((i) => {
            const d = s.view.board.decks[i],
              title = sourceTitles.get(d.id);
            return (
              <button
                key={i}
                className={"cutDeck " + cssSide(i)}
                aria-label={
                  "From deck " + letter(i) + (title ? " · " + title : "")
                }
                aria-pressed={
                  loading
                    ? readingDeck === i
                    : draft?.fromDeck === i && draft.track.id === d.id
                }
                aria-busy={loading && readingDeck === i}
                data-id={"sample-source-" + i}
                disabled={!title || !d.length}
                aria-description={
                  title
                    ? "Use " + title + " at the playhead"
                    : "Load a local track on deck " + letter(i)
                }
                onClick={() => void open(d.id, d.pos, undefined, i)}
              >
                {letter(i)}
              </button>
            );
          })}
        </div>
        {draft && !loading ? (
          <CutPanel
            draft={draft}
            id={source.current}
            position={s.audition}
            change={change}
          />
        ) : (
          <div className="cutEmpty">
            <Empty
              icon="cut"
              state={loading && "busy"}
              name={loading ? "Reading the waveform…" : "Choose a sound"}
            />
          </div>
        )}
        <SampleActions
          target={target}
          name={name}
          unavailable={!draft || loading}
          tooLong={tooLong}
          pending={pending}
          confirm={confirm}
          play={play}
          save={save}
          rename={(value) => {
            rename(editableLabel(value, target.nameLimit));
            report("");
            approve(false);
          }}
          error={error}
          feedback={feedback}
          marker={marker}
        />
        <SampleRack
          s={s}
          deck={deck}
          target={target}
          pending={pending}
          save={save}
          sourceTitles={sourceTitles}
          pick={pick}
          reopen={(pad) => void open(pad.cut.source, undefined, pad)}
        />
      </div>
    </Pop>
  );
}
