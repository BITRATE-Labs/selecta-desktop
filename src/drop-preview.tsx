import { createPortal } from "react-dom";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  blank,
  bpm,
  clock,
  external,
  HZ,
  mayUse,
  send,
  sides,
  type PhraseMarker,
  type Deck,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { useAnatomy } from "./use-anatomy";
import { useChoices, targets } from "./control-choices";
import { liveLoadMode } from "./pickup-rules";
import { Icon } from "./icons";
import { LabMark } from "./labs";
import { resolveRow, rowSource } from "./rekordbox";
import type { Sound } from "./sample-grid";
import { Fader } from "./widgets";
import { Painter, type Lane } from "./wave-painter";
import { wavePoints, waveSections, sectionHint } from "./wave-markers";
import { MixContext } from "./mix-context";
import { activeTags } from "./mix-marks";
import {
  initialPoint,
  previewMatch,
  savedPreviews,
  previewTrack,
  shiftPoint,
} from "./drop-preview-plan";
import { usePreviewTransport } from "./drop-preview-transport";
import "./drop-preview.css";

type Live = {
  openAudio: () => void;
  snapshot?: Snapshot;
  songs: (Song | undefined)[];
  liveLoad: boolean;
  shown?: readonly Side[];
};
const Context = createContext<Live | null>(null);
export function DropPreviewProvider({
  children,
  ...live
}: Live & { children: ReactNode }) {
  return <Context.Provider value={live}>{children}</Context.Provider>;
}
type Props = { song?: Song; put: (i: Side | undefined, song: Song) => void };
type Clip = Sound & {
  phrases?: PhraseMarker[];
  primary_drop?: number | null;
  has_grid?: boolean;
};
type Ready = { sound: Clip; song?: Song };
type Row = { clip?: Ready; error?: string; key: string };

function useClip(id: string, candidate?: Song) {
  const [row, set] = useState<Row>();
  // Native list rows can be aliases for the same file. Resolve once after
  // scrolling settles, and never render a previous row under a new title.
  const key =
    id +
    "/" +
    JSON.stringify([
      candidate?.marks,
      candidate?.phrases,
      candidate?.primary_drop,
    ]);
  const latest = useRef(candidate);
  useLayoutEffect(() => {
    latest.current = candidate;
  });
  useEffect(() => {
    if (!id) return;
    let alive = true;
    const open = async () => {
      const item = latest.current;
      const song = item && rowSource(id) ? await resolveRow(id) : item;
      if (!alive) return;
      const sound = await send<Clip>(song ? "drop_open" : "sample_open", {
        id: song?.id ?? id,
        marks: song?.marks,
      });
      if (!alive) return;
      set({
        key,
        clip: {
          sound,
          song: song && {
            ...song,
            id: sound.id,
            marks: sound.marks,
            phrases: sound.phrases ?? song.phrases,
            primary_drop:
              sound.primary_drop === undefined
                ? song.primary_drop
                : sound.primary_drop,
            has_grid: sound.has_grid ?? song?.has_grid,
          },
        },
      });
    };
    const timer = window.setTimeout(
      () =>
        void open().catch((e) => {
          if (alive) set({ key, error: String(e) });
        }),
      120,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, key]);
  return row?.key === key ? row : undefined;
}

export function DropPreview({
  song,
  put,
  slot,
  active,
}: Props & { slot: HTMLElement; active: boolean }) {
  const live = useContext(Context);
  const [open, setOpen] = useState(false);
  // Keep the trigger mounted through pointer-down activation. Only the active
  // pane may keep a private audition running.
  if (open && !active) setOpen(false);
  useEffect(() => {
    if (!open) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open]);
  const s = live?.snapshot;
  if (!s || s.review || !s.room?.online) return null;
  const board = s.view.board;
  const available = sides.filter(
    (i) =>
      board.decks[i]?.length &&
      !external(s.audio, i) &&
      (!live.shown || live.shown.includes(i)),
  );
  const master = board.tempo_master;
  const preferred =
    master != null && available.includes(master) && board.decks[master].playing
      ? master
      : (available.find((i) => board.decks[i].playing) ?? available[0]);
  const local = !!s.audio.choice.speaker_cue;
  const setup = !s.audio.running || (!s.audio.separate && !local);
  const reason = setup
    ? "Choose headphones or Cue through speakers in Audio."
    : preferred == null
      ? "Load a reference track first."
      : "";
  return (
    <>
      {createPortal(
        <div className="dpClosed">
          <button
            className="bare"
            aria-label="Drop Preview"
            data-id="open-drop-preview"
            aria-expanded={open}
            aria-pressed={open}
            data-hint={
              reason || "Hear the selected track with a deck in headphones"
            }
            onClick={() => setOpen(!open)}
          >
            <span className="previewIcon">
              <Icon name="phones" size={16} />
              <LabMark feature="dropPreview" />
            </span>
            <span>Drop Preview</span>
          </button>
        </div>,
        slot,
      )}
      {open && active && (
        <section
          className="dropPreview"
          aria-label="Drop Preview"
          data-id="drop-preview"
        >
          <button
            aria-label="Close Drop Preview"
            className="bare dpClose"
            data-hint="Return to normal monitoring · Esc"
            onClick={() => setOpen(false)}
          >
            <Icon name="close" />
          </button>
          {reason || preferred == null ? (
            <div role="status">
              <LabMark feature="dropPreview" /> {reason}{" "}
              {setup && (
                <button className="primary" onClick={live.openAudio}>
                  Set up audio
                </button>
              )}
            </div>
          ) : (
            <Preview
              key={s.room.invite + "/" + local}
              s={s}
              live={live}
              available={available}
              preferred={preferred}
              song={song}
              put={put}
            />
          )}
        </section>
      )}
    </>
  );
}

function Preview({
  s,
  live,
  preferred,
  available,
  song,
  put,
}: Props & { s: Snapshot; live: Live; preferred: Side; available: Side[] }) {
  const [pin, pinTo] = useState(preferred);
  const [lead, setLead] = useState(4);
  const [gain, volume] = useState(0.45);
  const [blend, cross] = useState(0.5);
  const [playing, play] = useState(false);
  const board = s.view.board;
  const ref = available.includes(pin) ? board.decks[pin] : undefined;
  const source = useClip(ref?.id ?? "");
  const candidate = useClip(
    song && !song.unavailable && !song.remote ? song.id : "",
    song,
  );
  const [anchor, pick] = useState<{ key: string; at: number }>();
  const key = pin + "/" + ref?.id + "/" + ref?.rev;
  const problem = !ref
    ? "Choose a loaded reference deck."
    : !song
      ? "Select a track to preview."
      : song.unavailable || song.remote
        ? "Choose a track with local audio."
        : source?.error || candidate?.error;
  const a = source?.clip,
    b = candidate?.clip;
  const tempo = bpm(board, pin);
  const tracks = ref && a && b && !problem;
  useEffect(() => {
    if (problem) play(false);
  }, [problem]);
  return (
    <>
      <div className="dpTools">
        <LabMark feature="dropPreview" />
        {s.audio.choice.speaker_cue && (
          <button
            className="bare"
            data-hint="Only your local output switches to preview. The room and recording keep the master."
            onClick={live.openAudio}
          >
            Local cue
          </button>
        )}
        <select
          aria-label="Pinned reference deck"
          value={ref ? pin : ""}
          onChange={(e) => {
            play(false);
            pinTo(Number(e.target.value) as Side);
          }}
        >
          {!ref && (
            <option disabled value="">
              Reference
            </option>
          )}
          {available.map((i) => (
            <option key={i} value={i}>
              Deck {i + 1}
            </option>
          ))}
        </select>
        <select
          aria-label="Beats before the selected point"
          value={lead}
          onChange={(e) => setLead(Number(e.target.value))}
        >
          {[0, 2, 4, 8, 16, 32, 64].map((n) => (
            <option key={n} value={n}>
              {n} beats
            </option>
          ))}
        </select>
        <label>
          <Icon name="phones" size={14} />
          <input
            aria-label="Preview volume"
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={gain}
            onChange={(e) => volume(Number(e.target.value))}
          />
        </label>
        <div className="dpBlend">
          Blend
          <Fader
            name="Reference and candidate blend"
            signal=""
            hint="Double-click to center"
            min={-1}
            zero={0}
            units="cross"
            v={blend * 2 - 1}
            on={(value) => cross((value + 1) / 2)}
          />
        </div>
      </div>
      {tracks && ref && a && b && song ? (
        ref.has_grid === false ||
        b.song?.has_grid === false ||
        !(tempo > 0 && ref.marks.bpm > 0 && b.sound.marks.bpm > 0) ? (
          <div role="status">Set a beat grid on both tracks first.</div>
        ) : (
          <Pair
            key={key + "/" + b.sound.id}
            s={s}
            live={live}
            song={song}
            put={put}
            side={pin}
            refDeck={ref}
            source={a}
            candidate={b}
            tempo={tempo}
            lead={lead}
            gain={gain}
            blend={blend}
            playing={playing}
            play={play}
            anchor={anchor?.key === key ? anchor.at : undefined}
            pick={(at) => pick({ key, at })}
          />
        )
      ) : (
        <div role="status">{problem || "Preparing headphones…"}</div>
      )}
    </>
  );
}

type PairProps = Props & {
  s: Snapshot;
  live: Live;
  song: Song;
  side: Side;
  refDeck: Deck;
  source: Ready;
  candidate: Ready;
  tempo: number;
  lead: number;
  gain: number;
  blend: number;
  playing: boolean;
  play: (b: boolean) => void;
  anchor?: number;
  pick: (at: number) => void;
};
function Pair({
  s,
  live,
  song,
  put,
  side,
  refDeck: a,
  source,
  candidate,
  tempo,
  lead,
  gain,
  blend,
  playing,
  play,
  anchor,
  pick,
}: PairProps) {
  const b = candidate.sound;
  const refSong = live.songs[side];
  const { groups, tags } = useContext(MixContext);
  const previewTags = useMemo(
    () => activeTags(groups, [a.id, b.id], tags),
    [groups, tags, a.id, b.id],
  );
  const { rows: left } = useAnatomy(refSong, a, true);
  const marked = useMemo(
    () => savedPreviews(previewTags, a.id, b.id, a.length, b.frames),
    [previewTags, a.id, b.id, a.length, b.frames],
  );
  const { rows: right } = useAnatomy(
    candidate.song,
    { id: b.id, marks: b.marks, length: b.frames, has_grid: b.has_grid },
    true,
  );
  const [refDefault] = useState(() =>
    initialPoint(left, a.pos, (HZ * 60) / a.marks.bpm),
  );
  const at = anchor ?? refDefault;
  useEffect(() => {
    if (anchor === undefined) pick(at);
  }, [anchor, pick, at]);
  const [targetAt, choose] = useState(() => {
    const primary = candidate.song?.primary_drop;
    return (
      right.find((row) => row.kind === "drop" && row.at === primary)?.at ??
      initialPoint(right, 0, (HZ * 60) / b.marks.bpm)
    );
  });
  const { position, span, starting, error, reset } = usePreviewTransport(
    {
      speakerCue: !!s.audio.choice.speaker_cue,
      reference: { id: a.id, at, bpm: a.marks.bpm },
      candidate: { id: b.id, at: targetAt, bpm: b.marks.bpm },
      side,
      rev: a.rev,
      tempo,
      lead,
    },
    playing,
    play,
    gain,
    blend,
  );
  const intent = {
    side,
    id: a.id,
    candidateId: b.id,
    rev: a.rev,
    at,
    targetAt,
  };
  const board = s.view.board;
  const choices = useChoices();
  const mapped = targets(s);
  const safe = (live.shown ?? sides).filter((i) => {
    const now = board.decks[i],
      d = (s.plan ?? board).decks[i];
    return (
      i !== side &&
      !s.checking?.[i] &&
      !s.copying?.[i] &&
      !external(s.audio, i) &&
      !d.offered &&
      !now.playing &&
      !d.playing &&
      !d.holding &&
      !d.jog?.touch &&
      !d.jog?.frames &&
      !d.jog?.reverse &&
      mayUse(d, s) &&
      mayUse(now, s) &&
      now.rev === d.rev &&
      liveLoadMode(choices, mapped, i) !== "paused"
    );
  });
  const [chosen, setChosen] = useState<Side>();
  const destination = chosen ?? safe.find((i) => board.decks[i].id === blank);
  const pair =
    destination != null && safe.includes(destination)
      ? previewMatch(
          intent,
          a,
          {
            ...board.decks[destination],
            id: b.id,
            marks: b.marks,
            length: b.frames,
            has_grid: b.has_grid,
            pos: 0,
            loop_in: 0,
            loop_out: 0,
          },
          tempo,
          HZ,
          refSong,
        )
      : undefined;
  const reason = !live.liveLoad
    ? "Enable Live load and turn off Auto Mix to align."
    : !a.playing || (a.sync && !board.decks[a.leader].playing)
      ? "Start the reference deck to line up a live load."
      : destination == null || !safe.includes(destination)
        ? "Choose an available deck for the new track."
        : s.room?.group && (song.privateList || song.privateTrack)
          ? "Share this track before loading it into the room."
          : !pair
            ? "Choose a future phrase and check the tempo range."
            : "";
  const offset = ((position - (span?.lead ?? 0)) * tempo) / (HZ * 60);
  const view = Math.floor((offset + 8) / 32) * 32;
  return (
    <>
      <Line
        title={source.sound.title}
        rows={left}
        sound={source.sound}
        at={at}
        select={pick}
        song={refSong}
        marks={a.marks}
        mixTags={previewTags.get(a.id)}
        offset={offset}
        view={view}
        name="Reference"
      />
      <Line
        title={song.title}
        rows={right}
        sound={b}
        at={targetAt}
        select={choose}
        song={candidate.song}
        marks={b.marks}
        mixTags={previewTags.get(b.id)}
        offset={offset}
        view={view}
        name="Candidate"
      />
      {marked.length > 0 && (
        <div className="dpMarks" role="group" aria-label="Marked arrangements">
          Marked
          {marked.map((m) => (
            <button
              type="button"
              key={m.at + "/" + m.targetAt}
              aria-pressed={m.at === at && m.targetAt === targetAt}
              data-hint={
                "Reference " +
                clock(m.at, true) +
                " · Candidate " +
                clock(m.targetAt, true)
              }
              onClick={() => {
                pick(m.at);
                choose(m.targetAt);
              }}
            >
              <span aria-hidden="true" style={{ color: m.color }}>
                ◆
              </span>
              {clock(m.at)} × {clock(m.targetAt)}
            </button>
          ))}
        </div>
      )}
      <div className="dpActions">
        <button
          className="primary"
          aria-label={playing ? "Pause preview" : "Play preview"}
          data-id="drop-play"
          onClick={() => play(!playing)}
        >
          <Icon name={playing ? "pause" : "play"} size={14} />
          {starting
            ? "Starting…"
            : playing
              ? "Pause"
              : position > 0
                ? "Resume"
                : "Preview"}
        </button>
        <button aria-label="Stop preview and rewind" onClick={reset}>
          <Icon name="stop" size={14} />
        </button>
        <span className="dpTiming">
          {pair?.advanced
            ? "Next phrase · " + clock(pair.at)
            : tempo.toFixed(1) + " BPM"}
        </span>
        <select
          aria-label="Load destination"
          value={
            destination != null && safe.includes(destination) ? destination : ""
          }
          onChange={(e) => setChosen(Number(e.target.value) as Side)}
        >
          <option value="" disabled>
            Deck
          </option>
          {safe.map((i) => (
            <option key={i} value={i}>
              {board.decks[i].id === blank ? "Deck " : "Replace "}
              {i + 1}
            </option>
          ))}
        </select>
        <button
          data-id="drop-load"
          disabled={!!reason}
          data-hint={
            reason || "Start on the selected deck at the matching beat"
          }
          onClick={() => {
            if (reason || !pair || destination == null) return;
            reset();
            put(destination, previewTrack(song, { ...intent, at: pair.at }));
          }}
        >
          Load &amp; align
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
    </>
  );
}

function Line({
  title,
  rows,
  sound,
  at,
  select,
  song,
  marks,
  mixTags,
  offset,
  view,
  name,
}: {
  title: string;
  rows: PhraseMarker[];
  sound: Clip;
  at: number;
  select: (n: number) => void;
  song?: Song;
  marks: Clip["marks"];
  mixTags: Lane["mixTags"];
  offset: number;
  view: number;
  name: string;
}) {
  const { bpm, grid, cue, bar_offset = 0, phrase_offset = 0 } = marks;
  const step = (HZ * 60) / bpm;
  const points = useMemo(
    () => wavePoints(song?.mine, song?.source),
    [song?.mine, song?.source],
  );
  const data = useMemo(
    () => new Uint8Array(sound.overview.flat()),
    [sound.overview],
  );
  const before = shiftPoint(at, -1, rows),
    after = shiftPoint(at, 1, rows);
  const node = useRef<HTMLCanvasElement>(null);
  const start = at + (view - 8) * step,
    span = 32 * step;
  useLayoutEffect(() => {
    const canvas = node.current!;
    const painter = new Painter(canvas);
    const sections = waveSections(rows, true, true);
    const draw = () => {
      painter.setup(
        {
          fixed: true,
          side: 0,
          rev: 0,
          id: sound.id,
          length: sound.frames,
          pos: start + span / 2,
          span,
          w: canvas.clientWidth,
          h: canvas.clientHeight,
          scale: devicePixelRatio,
          text: 1,
          beat: step,
          grid,
          cue,
          barOffset: bar_offset,
          phraseOffset: phrase_offset,
          points,
          sections,
          mixTags,
          markers: true,
          ruler: true,
          color: "#247cd8",
          waveColor: "3band",
          fitQuiet: false,
          overview: false,
          longBars: false,
          loop_in: 0,
          loop_out: 0,
        },
        data,
      );
      painter.draw(undefined, 0);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [
    sound.id,
    sound.frames,
    data,
    start,
    span,
    step,
    grid,
    cue,
    bar_offset,
    phrase_offset,
    points,
    rows,
    mixTags,
  ]);
  return (
    <div className="dpLine">
      <span className="dpTitle">{title}</span>
      <button
        disabled={before == null}
        aria-label={name + " previous phrase"}
        onClick={() => before != null && select(before)}
      >
        <Icon name="arrow" reverse size={12} />
      </button>
      <select
        aria-label={name + " phrase"}
        value={at}
        onChange={(e) => select(Number(e.target.value))}
      >
        {!rows.some((r) => r.at === at) && (
          <option value={at}>{clock(at)}</option>
        )}
        {rows.map((r, index) => (
          <option key={index} value={r.at}>
            {sectionHint(r)} {clock(r.at)}
          </option>
        ))}
      </select>
      <button
        disabled={after == null}
        aria-label={name + " next phrase"}
        onClick={() => after != null && select(after)}
      >
        <Icon name="arrow" size={12} />
      </button>
      <div className="dpWave">
        <canvas ref={node} aria-hidden="true" />
        {view === 0 && <i className="dpAnchor" />}
        <i
          className="dpHead"
          style={{ left: ((offset - view + 8) / 32) * 100 + "%" }}
        />
      </div>
      {([-1, 1] as const).map((n) => (
        <button
          key={n}
          aria-label={
            name + (n === -1 ? " back one beat" : " forward one beat")
          }
          disabled={at + n * step < 0 || at + n * step >= sound.frames}
          onClick={() => select(Math.round(at + n * step))}
        >
          {n === 1 ? "+1" : "−1"}
        </button>
      ))}
    </div>
  );
}
