import { exactId } from "./rekordbox";
import { createContext, useEffect, useMemo, useRef, useState } from "react";
import {
  act,
  cssSide,
  hasInputs,
  issue,
  send,
  slide,
  sides,
  letter,
  type Snapshot,
  type Library,
  type SamplePad,
  type Side,
} from "./api";
import { hits } from "./music";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import {
  initialRange,
  SampleGrid,
  type Sound,
  type Range,
} from "./sample-grid";
import "./sampler.css";

export type SampleStart = {
  deck?: Side;
  id?: string;
  at?: number;
  pad?: number;
};
export const OpenSampler = createContext<
  ((intent: SampleStart) => void) | null
>(null);
type Draft = { track: Sound; range: Range; fromDeck?: Side };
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
  const songs = useMemo(() => {
    const q = word.toLowerCase().trim();
    const found = [];
    for (const song of lib.songs) {
      if (
        !song.unavailable &&
        !song.remote &&
        (!q || (song.title + " " + song.artist).toLowerCase().includes(q))
      )
        found.push(song);
      if (found.length === 8) break;
    }
    return found;
  }, [lib.songs, word]);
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
              <strong>{t.title}</strong>
              <small>{t.artist}</small>
            </button>
          ))}
          {!songs.length && <p>No matching tracks</p>}
        </div>
      )}
    </div>
  );
}

export function SampleEditor({ s, lib, initial, close }: Props) {
  const group = s.room?.group;
  const room = !!group;
  const shared = s.room?.role !== "solo" && !room;
  const slots = group?.samples ?? s.samples ?? [];
  const deck = initial.deck ?? 0;
  const channel = s.view.board.decks[deck];
  const [index, select] = useState(initial.pad ?? s.pads.pages[deck] * 8);
  const page = index >> 3;
  const assigned = slots.find((slot) => slot.index === index);
  const [draft, edit] = useState<Draft>();
  const [name, rename] = useState("");
  const [loading, wait] = useState(false);
  const [readingDeck, readDeck] = useState<Side>();
  const [error, warn] = useState("");
  const [confirm, approve] = useState(false);
  const [pending, submit] = useState(false);
  const [feedback, report] = useState("");
  const ticket = useRef(0);
  const preview = s.audition != null;
  const playing = !!(
    s.view.board.sampler?.mask && s.view.board.sampler.mask & (1 << index)
  );
  const idle =
    !s.record &&
    !hasInputs(s.audio) &&
    !room &&
    !shared &&
    !s.view.board.sampler?.mask &&
    !s.view.board.decks.some((d) => d.playing);
  const listen = s.audio.running && (s.audio.separate || idle);
  const length = draft ? draft.range.end - draft.range.start : 0;
  const tooLong = !!draft && length > draft.track.limit;
  const cut = draft
    ? { source: draft.track.id, start: draft.range.start, end: draft.range.end }
    : undefined;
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
  ) => {
    const current = ++ticket.current;
    readDeck(fromDeck);
    wait(true);
    warn("");
    report("");
    stop();
    approve(false);
    try {
      const track = await send<Sound | null>(
        "sample_open",
        id ? { id: await exactId(id) } : { file: true },
      );
      if (current !== ticket.current || !track) return;
      source.current++;
      edit({ track, fromDeck, range: initialRange(track, at, saved?.cut) });
      rename(saved?.name || track.title.substring(0, 24) || "Sample");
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
    stop();
  };
  useEffect(() => {
    const saved =
      initial.pad != null
        ? status.current.slots.find((p) => p.index === initial.pad)
        : undefined;
    if (saved && sourceTitles.has(saved.cut.source))
      void open(saved.cut.source, undefined, saved);
    else if (initial.id && sourceTitles.has(initial.id))
      void open(initial.id, initial.at, undefined, initial.deck);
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
  const save = async (clear = false) => {
    if (!clear && !cut) return;
    if (room && !clear && draft?.track.private && !confirm) {
      approve(true);
      return;
    }
    submit(true);
    warn("");
    report("");
    stop();
    const tag = ticket.current;
    try {
      await send("sample_edit", {
        index,
        cut,
        name,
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
          if (
            clear
              ? !next
              : next &&
                next.name === name.trim() &&
                next.cut.source === cut?.source &&
                next.cut.start === cut.start &&
                next.cut.end === cut.end
          )
            break;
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
          ? "Original sound restored"
          : (room ? "Shared on pad " : "Saved to pad ") + (index + 1),
      );
      approve(false);
    } catch (e) {
      warn(String(e));
    } finally {
      submit(false);
    }
  };
  const monitor = s.view.phones.sampler;
  const sub = room ? "Room pads" : shared ? "Built-in sounds" : "My pads";
  const shareText = confirm
    ? "Share private cut"
    : room
      ? "Share on pad"
      : "Save to pad";
  const hasPermission =
    !shared &&
    (!group ||
      group.timing.leader === s.room?.role ||
      s.view.board.decks.some((d) => d.owner === s.room?.role));
  return (
    <Pop
      title="Sampler"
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
          <section className="cutPanel">
            <header>
              <div>
                {draft.fromDeck != null && (
                  <span className={"cutOrigin " + cssSide(draft.fromDeck)}>
                    Deck {letter(draft.fromDeck)}
                  </span>
                )}
                <strong data-id="cut-title">{draft.track.title}</strong>
                <span>{draft.track.artist}</span>
              </div>
              {draft.track.private && (
                <span className="privateSample">
                  <Icon name="lock" size={13} /> Private
                </span>
              )}
              <span>{Number(draft.track.marks.bpm.toFixed(2))} BPM</span>
            </header>
            <SampleGrid
              key={source.current}
              track={draft.track}
              range={draft.range}
              update={change}
              position={s.audition}
            />
          </section>
        ) : (
          <div className="cutEmpty">
            <Icon name={loading ? "waves" : "cut"} size={34} />
            <h3>{loading ? "Reading the waveform…" : "Choose a sound"}</h3>
            <p>
              {loading
                ? ""
                : "Open an audio file, search your library or pick a loaded deck."}
            </p>
          </div>
        )}
        <div className="cutEditLine">
          <button
            data-id="sample-preview"
            className={preview ? "on" : ""}
            disabled={!draft || tooLong || loading || (!listen && !preview)}
            onClick={() => void play()}
            title={
              s.audio.separate
                ? "Listen in headphones"
                : "Listen on the idle stereo output"
            }
          >
            <Icon
              name={preview ? "stop" : s.audio.separate ? "phones" : "play"}
              size={15}
            />
            {preview ? "Stop" : s.audio.separate ? "Preview in cue" : "Preview"}
          </button>
          <input
            aria-label="Sample name"
            data-id="cut-name"
            maxLength={32}
            placeholder="Pad name"
            disabled={!draft || loading}
            value={name}
            onChange={(e) => {
              rename(e.target.value);
              report("");
            }}
          />
          <button
            data-id="sample-save"
            className="primary"
            disabled={
              !draft ||
              tooLong ||
              !name.trim() ||
              loading ||
              pending ||
              !hasPermission ||
              !!(room && playing)
            }
            onClick={() => void save()}
          >
            {pending ? "Saving…" : shareText + " " + (index + 1)}
          </button>
        </div>
        <div className="cutNotice" role="status">
          {error ? (
            <span className="bad">{error}</span>
          ) : tooLong ? (
            "Choose up to 2 min 8 s. Use In and Out to shorten the selection."
          ) : feedback ? (
            <span className="good">{feedback}</span>
          ) : !hasPermission ? (
            shared ? (
              "Custom pads work in practice and private rooms."
            ) : (
              "Take a deck to change room pads."
            )
          ) : room && playing ? (
            "Stop this pad before changing its sound."
          ) : confirm ? (
            "This track is private. Only the selected audio and pad name will be shared."
          ) : !listen ? (
            "Separate headphones are needed to preview during a mix."
          ) : room ? (
            "Everyone in the room can play the selected cut."
          ) : (
            "Choose a pad below. Your original file stays untouched."
          )}
        </div>
        <div className="cutBottom">
          <section className="cutRack">
            <div className="cutBar">
              <h3>{sub}</h3>
              <div className="cutSteps">
                {[0, 1].map((k) => (
                  <button
                    key={k}
                    data-id={"sample-page-" + k}
                    disabled={pending}
                    aria-pressed={k === page}
                    onClick={() => pick(k * 8)}
                  >
                    {k === 0 ? "1–8" : "9–16"}
                  </button>
                ))}
              </div>
              {assigned && sourceTitles.has(assigned.cut.source) && (
                <button
                  data-id="sample-reopen"
                  className="bare"
                  onClick={() =>
                    void open(assigned.cut.source, undefined, assigned)
                  }
                >
                  <Icon name="cut" size={14} />
                  Edit cut
                </button>
              )}
              {assigned && hasPermission && (
                <button
                  data-id="sample-reset"
                  className="bare"
                  title={"Restore " + hits[index]}
                  disabled={pending || !!(room && playing)}
                  onClick={() => void save(true)}
                >
                  <Icon name="reset" size={14} />
                  Restore
                </button>
              )}
            </div>
            <div className="targetPads">
              {Array.from({ length: 8 }, (_, n) => {
                const slot = page * 8 + n,
                  pad = slots.find((p) => p.index === slot),
                  label = pad?.name ?? hits[slot];
                return (
                  <button
                    data-id={"target-" + slot}
                    key={slot}
                    disabled={pending}
                    aria-pressed={index === slot}
                    onClick={() => pick(slot)}
                    className={pad ? "customHit" : ""}
                    title={label}
                  >
                    <small>{slot + 1}</small>
                    <strong>
                      {pad?.failed
                        ? "Missing"
                        : pad && !pad.ready
                          ? room
                            ? "Sending…"
                            : "Loading…"
                          : label}
                    </strong>
                  </button>
                );
              })}
            </div>
          </section>
          <section className="cutOutput">
            <h3>Sampler mix</h3>
            <label>
              Level
              <input
                aria-label="Sampler level"
                type="range"
                min="0"
                max="1"
                step=".001"
                value={s.view.board.sampler?.level ?? 0.55}
                onChange={(e) =>
                  slide(deck, channel, "sample_level", +e.target.value)
                }
              />
            </label>
            <div>
              <button
                title="Sampler headphone cue"
                aria-label="Sampler headphone cue"
                aria-pressed={!!monitor}
                onClick={() => issue("phones", { op: "sample" })}
              >
                <Icon name="phones" size={15} />
                Cue
              </button>
              <button
                data-id="stop-samples"
                onClick={() => act(deck, channel, "sample", 0)}
              >
                <Icon name="stop" size={12} />
                Stop all
              </button>
            </div>
          </section>
        </div>
      </div>
    </Pop>
  );
}
