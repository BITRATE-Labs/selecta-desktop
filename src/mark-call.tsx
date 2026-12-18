import { useRef, useState, useLayoutEffect } from "react";
import {
  act,
  bpm,
  clock,
  complain,
  send,
  HZ,
  issue,
  letter,
  type Deck,
  type Side,
  type Song,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { hint, placeCard } from "./deck-hints";

type Point = { at: number; name: string; key?: string };
export function landmarks(d: Deck, song: Song | undefined, auto: boolean) {
  const points = new Map<number, Point>();
  function add(p: Point) {
    if (p.at >= 0 && p.at < d.length) points.set(Math.round(p.at), p);
  }
  if (auto)
    for (const p of song?.suggestions ?? []) {
      add({ at: p.at, name: "Auto · " + p.kind });
      if (p.bass_at != null) add({ at: p.bass_at, name: "Auto · bass" });
    }
  add({ at: d.marks.cue, name: "Start cue" });
  if (d.marks.drop > 0) add({ at: d.marks.drop, name: "Drop" });
  const hidden = new Set(song?.mine?.hidden);
  for (const cue of [
    ...(song?.source?.cues ?? []).filter((p) => !hidden.has(p.key)),
    ...(song?.mine?.cues ?? []),
  ]) {
    if (cue.slot != null && !auto) continue;
    add({
      at: cue.at,
      key: cue.key,
      name:
        cue.name ||
        (cue.slot != null
          ? "Pad " + (cue.slot + 1)
          : cue.end
            ? "Saved loop"
            : "Memory cue"),
    });
  }
  return [...points.values()].sort((a, b) => a.at - b.at);
}
type Props = {
  i: Side;
  s: Snapshot;
  songs: (Song | undefined)[];
  disabled: boolean;
};
const upcoming = (d: Deck, song?: Song) =>
  landmarks(d, song, true).filter((p) => p.at > d.pos + 1);
function Align({ s, i, songs, leader }: Props & { leader: Side }) {
  const board = s.view.board;
  const d = board.decks[i],
    master = board.decks[leader];
  const [marks, capture] = useState<Point[][]>([[], []]);
  const request = useRef(0);
  const [index, select] = useState([0, 0]);
  const source = marks[0][index[0]],
    target = marks[1][index[1]];
  const stopped = !bpm(board, leader) || !bpm(board, i);
  const at =
    source && target && !stopped
      ? target.at -
        ((source.at - master.pos) * (bpm(board, i) / d.marks.bpm)) /
          (bpm(board, leader) / master.marks.bpm)
      : 0;
  const warning = stopped
    ? "Raise both tempo faders above −100% to align."
    : !source || !target
      ? "Each track needs an upcoming cue."
      : master.playing !== d.playing
        ? "Play both decks or pause both decks first."
        : d.loop_out > d.loop_in || master.loop_out > master.loop_in
          ? "Exit both loops to align."
          : source.at <= master.pos || target.at <= d.pos
            ? "That point has passed. Choose another."
            : at < 0
              ? "Choose a later point on deck " + letter(i) + "."
              : "";
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current!;
    const place = () => placeCard(el, anchor.current!);
    el.addEventListener("toggle", place);
    window.addEventListener("resize", place);
    return () => {
      el.removeEventListener("toggle", place);
      window.removeEventListener("resize", place);
    };
  }, []);
  const id = "align-" + i;
  return (
    <>
      <button
        ref={anchor}
        popoverTarget={id}
        onClick={() => {
          if (!panel.current?.matches(":popover-open")) {
            // The control strip may still show the previous frame after
            // a seek. Pin both lists to one fresh mixer snapshot on open.
            // Don't silently change the selection when a point passes.
            const ticket = ++request.current;
            capture([[], []]);
            select([0, 0]);
            void send<Snapshot>("snapshot")
              .then(({ view }) => {
                if (
                  ticket !== request.current ||
                  !panel.current?.matches(":popover-open")
                )
                  return;
                const m = view.board.decks[leader],
                  f = view.board.decks[i];
                if (
                  m.rev !== master.rev ||
                  m.id !== master.id ||
                  f.rev !== d.rev ||
                  f.id !== d.id ||
                  view.board.tempo_master !== leader
                ) {
                  panel.current.hidePopover();
                  return;
                }
                const lead = upcoming(m, songs[leader]),
                  follow = upcoming(f, songs[i]);
                const distance = lead.length
                  ? ((lead[0].at - m.pos) *
                      (bpm(view.board, i) / f.marks.bpm)) /
                    (bpm(view.board, leader) / m.marks.bpm)
                  : 0;
                capture([lead, follow]);
                select([
                  0,
                  Math.max(
                    0,
                    follow.findIndex((p) => p.at >= distance),
                  ),
                ]);
              })
              .catch(complain);
          }
        }}
        data-id={id}
        {...hint(
          "Align points",
          "Choose a cue on each deck. Only this deck moves.",
        )}
        aria-label={"Align deck " + letter(i) + " to master " + letter(leader)}
      >
        <Icon name="link" size={13} />
        <span>Align</span>
      </button>
      <div
        id={id}
        className="alignCard"
        ref={panel}
        popover="auto"
        role="dialog"
        aria-label="Align points"
        onKeyDown={(e) => e.stopPropagation()}
      >
        <h3>Align points</h3>
        {[leader, i].map((deck, k) => (
          <label key={deck}>
            <strong>
              {k === 0 ? "Master " : "Move deck "}
              {letter(deck)}
            </strong>
            <select
              data-id={"align-point-" + k}
              value={index[k]}
              onChange={(e) =>
                select(
                  index.map((v, j) => (k === j ? Number(e.target.value) : v)),
                )
              }
            >
              {!marks[k].length && (
                <option value={0}>No upcoming points</option>
              )}
              {marks[k].map((point, j) => (
                <option key={j} value={j}>
                  {clock(point.at, true)} · {point.name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <p>
          {warning ||
            "Deck " +
              letter(i) +
              " will move to " +
              clock(at, true) +
              ". " +
              (d.playing
                ? "Both tracks keep playing."
                : "Both decks stay paused.")}
        </p>
        <button
          className="primary"
          data-id="align-confirm"
          disabled={!!warning}
          onClick={() => {
            panel.current?.hidePopover();
            void issue("control", {
              change: {
                side: i,
                id: d.id,
                rev: d.rev,
                op: "align_point",
                value: target.at,
                align: {
                  id: master.id,
                  rev: master.rev,
                  leader,
                  at: source.at,
                },
              },
            });
          }}
        >
          Move deck {letter(i)}
        </button>
      </div>
    </>
  );
}
function MemoryButton({ i, s, disabled }: Props) {
  const d = s.view.board.decks[i];
  const [saved, confirm] = useState(0);
  useLayoutEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => confirm(0), 650);
    return () => window.clearTimeout(timer);
  }, [saved]);
  function save() {
    void send("cues", { side: i, id: d.id, rev: d.rev, action: "memory" })
      .then(() => confirm((v) => v + 1))
      .catch(complain);
  }
  return (
    <button
      type="button"
      disabled={disabled}
      className={"memoryAdd" + (saved ? " saved" : "")}
      data-id={"memory-add" + i}
      data-midi={"abcd"[i] + ".memory"}
      aria-label={"Save memory cue on deck " + letter(i)}
      {...hint(
        "Save memory cue",
        "Marks the nearest beat without moving playback.",
      )}
      onPointerDown={(e) => {
        if (e.isPrimary && e.button === 0) save();
      }}
      onClick={(e) => {
        // Keyboard and assistive activation have no preceding pointer press.
        if (e.detail === 0) save();
      }}
    >
      <Icon name={saved ? "check" : "addFlag"} size={15} />
    </button>
  );
}
export function MarkJumps(props: Props) {
  const { s, i, songs, disabled } = props,
    d = s.view.board.decks[i],
    leader = s.view.board.tempo_master;
  const points = landmarks(d, songs[i], false);
  const pair = [
    points.findLast((p) => p.at < d.pos - 1),
    points.find((p) => p.at > d.pos + 1),
  ];
  const looping = d.loop_out > d.loop_in,
    pin = d.jog?.pin;
  const size = ((d.loop_out - d.loop_in) * d.marks.bpm) / (HZ * 60);
  return (
    <div
      className="markPads"
      role="group"
      aria-label={"Memory cues and loop on deck " + letter(i)}
    >
      <MemoryButton key={d.id + "/" + d.rev} {...props} />
      {pair.map((p, k) => {
        const action = k ? "Next memory cue" : "Previous memory cue";
        return (
          <button
            key={k}
            disabled={disabled || !p}
            aria-label={action + " on deck " + letter(i)}
            data-midi={"abcd"[i] + (k ? ".next" : ".prev")}
            data-id={(k ? "memory-next" : "memory-prev") + i}
            {...hint(
              action,
              p ? p.name + " · " + clock(p.at) : "No cue in this direction.",
            )}
            onClick={() => {
              if (p)
                void (p.key
                  ? issue("cues", {
                      side: i,
                      id: d.id,
                      rev: d.rev,
                      key: p.key,
                      action: "go",
                    })
                  : act(i, d, "seek", p.at));
            }}
          >
            <Icon name="arrow" reverse={!k} size={13} />
          </button>
        );
      })}
      <button
        disabled={disabled || (looping && size < 0.125 - 1e-6)}
        data-id={"loop-in" + i}
        data-midi={"abcd"[i] + ".loopin"}
        className="edgeLoop"
        aria-pressed={looping || pin != null}
        aria-label={looping ? "Halve loop" : "Loop in"}
        {...hint(
          looping ? "Halve loop" : "Loop in",
          looping
            ? "Keep the start and bring the end closer."
            : "Mark the start. Press Out at the end.",
        )}
        onClick={() => act(i, d, "loop_in")}
      >
        {looping ? "½" : "In"}
      </button>
      {looping && (
        <button
          disabled={disabled}
          className="edgeLoop"
          aria-pressed="true"
          data-id={"exit-loop" + i}
          aria-label="Exit loop"
          {...hint("Exit loop", "Continue playing beyond the end.")}
          onClick={() => act(i, d, "loop", 0)}
        >
          <Icon name="loop" size={13} />
        </button>
      )}
      <button
        disabled={
          disabled ||
          (looping
            ? size > 64 + 1e-6 || d.loop_out * 2 - d.loop_in > d.length
            : pin == null)
        }
        data-id={"loop-out" + i}
        data-midi={"abcd"[i] + ".loopout"}
        className="edgeLoop"
        aria-pressed={looping}
        aria-label={looping ? "Double loop" : "Loop out"}
        {...hint(
          looping ? "Double loop" : "Loop out",
          looping
            ? "Keep the start and extend the end."
            : "Set the end and start looping.",
        )}
        onClick={() => act(i, d, "loop_out")}
      >
        {looping ? "2×" : "Out"}
      </button>
      {leader != null &&
        leader !== i &&
        !!s.view.board.decks[leader].length &&
        !disabled &&
        s.room?.role === "solo" && (
          <Align
            key={leader + "-" + s.view.board.decks[leader].rev + "-" + d.rev}
            {...props}
            leader={leader}
          />
        )}
    </div>
  );
}
