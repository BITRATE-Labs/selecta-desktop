import {
  useCallback,
  useContext,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
import {
  act,
  bpm,
  clock,
  complain,
  send,
  HZ,
  issue,
  letter,
  mayUse,
  type Side,
  type Song,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { MixContext } from "./mix-context";
import { SetAlignment } from "./align-wave";
import { landmarks, smartSnap, snapLeader } from "./smart-snap";
import { hint } from "./deck-hints";

type Props = {
  i: Side;
  s: Snapshot;
  songs: (Song | undefined)[];
  disabled: boolean;
  snapInTransport?: boolean;
};
export function TransportSnap(props: Props) {
  return (
    <Align
      key={props.s.view.board.decks.map((d) => d.rev + ":" + d.id).join("/")}
      {...props}
      snapOnly
    />
  );
}
function Align({
  s,
  i,
  songs,
  disabled,
  snapInTransport,
  snapOnly,
}: Props & { snapOnly?: boolean }) {
  const publish = useContext(SetAlignment);
  const { tags } = useContext(MixContext);
  const anchor = useRef<HTMLButtonElement>(null);
  const request = useRef(0);
  const [open, setOpen] = useState(false);
  const cancel = useCallback(() => {
    ++request.current;
    setOpen(false);
    publish(null);
  }, [publish]);
  useLayoutEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const t = event.target;
      if (
        !(t instanceof Element) ||
        anchor.current?.contains(t) ||
        t.closest(".alignTargets")
      )
        return;
      // A lane may still be measuring, loading its cues or covered by a
      // playhead. Never let the ordinary waveform seek handle this press.
      if (t.closest(".wave")) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      cancel();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      cancel();
      anchor.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      publish(null);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open, publish, cancel]);

  async function begin(auto = false) {
    if (open) return cancel();
    setOpen(true);
    const ticket = ++request.current;
    try {
      const {
        view: { board },
      } = await send<Snapshot>("snapshot");
      if (ticket !== request.current || !anchor.current) return;
      const sides = board.decks.flatMap((d, n) =>
        d.length ? [n as Side] : [],
      );
      if (
        sides.some(
          (side) =>
            board.decks[side].id !== s.view.board.decks[side].id ||
            board.decks[side].rev !== s.view.board.decks[side].rev,
        )
      )
        return cancel();
      const marks = sides.map((side) => {
        const d = board.decks[side];
        return landmarks(d, songs[side], true, tags.get(d.id)).filter(
          (p) => p.at > d.pos + 1,
        );
      });
      if (marks.filter((list) => list.length).length < 2) {
        cancel();
        complain("Two decks need upcoming cues.");
        return;
      }
      // Suggestions are never selections. Only explicit picks determine
      // the reference and moving decks, regardless of tempo leadership.
      let first: { lane: number; point: number } | undefined;
      function show() {
        const base = first?.lane ?? sides.indexOf(board.tempo_master ?? i);
        const a = sides[base];
        const index = marks.map(() => -1);
        let best = Infinity;
        if (a != null) {
          const source = first ? [marks[base][first.point]] : marks[base];
          for (const [lane, b] of sides.entries()) {
            if (b === a || (!first && a !== i && b !== i)) continue;
            const result = smartSnap(
              [source, marks[lane]],
              board.decks[a],
              board.decks[b],
              bpm(board, a),
              bpm(board, b),
              HZ,
            );
            if (!result) continue;
            if (first) index[lane] = result.index[1];
            else if (result.cost < best) {
              best = result.cost;
              index.fill(-1);
              index[base] = result.index[0];
              index[lane] = result.index[1];
            }
          }
        }
        publish({ sides, marks, index, first, choose });
      }
      function choose(lane: number, point: number, targetAt?: number) {
        if (ticket !== request.current) return;
        if (!first || first.lane === lane) {
          first = { lane, point };
          show();
          return;
        }
        const leader = sides[first.lane],
          side = sides[lane];
        const ref = board.decks[leader],
          target = board.decks[side];
        const at = marks[first.lane][first.point].at;
        cancel();
        if (!mayUse(target, s)) {
          complain("Choose a deck you control as the second point.");
          return;
        }
        void issue("control", {
          change: {
            side,
            id: target.id,
            rev: target.rev,
            op: "align_point",
            value: targetAt ?? marks[lane][point].at,
            align: { leader, id: ref.id, rev: ref.rev, at },
          },
        });
      }
      if (auto) {
        const leader = snapLeader(board.decks, board.tempo_master, i);
        const a = sides.indexOf(leader ?? i),
          b = sides.indexOf(i);
        const pair =
          leader != null && leader !== i && a >= 0 && b >= 0
            ? smartSnap(
                [marks[a], marks[b]],
                board.decks[leader],
                board.decks[i],
                bpm(board, leader),
                bpm(board, i),
                HZ,
              )
            : undefined;
        if (!pair) {
          cancel();
          complain("No matching upcoming cues. Try Align.");
          return;
        }
        first = { lane: a, point: pair.index[0] };
        choose(b, pair.index[1], pair.targetAt);
      } else show();
    } catch (error) {
      if (ticket !== request.current) return;
      cancel();
      complain(error);
    }
  }
  const master = s.view.board.tempo_master;
  const reference = snapLeader(s.view.board.decks, master, i);
  return (
    <>
      {!snapOnly && (
        <button
          ref={anchor}
          className="alignButton"
          aria-pressed={open}
          data-id={"align-" + i}
          onClick={() => void begin()}
          {...hint(
            "Align",
            "Click two waveform cues. The second deck moves and plays or pauses to match the first, even if it’s master. Esc cancels.",
          )}
          aria-label={"Align cues on deck " + letter(i)}
        >
          <Icon name="alignCues" size={15} />
        </button>
      )}
      {!snapInTransport && (
        <button
          ref={snapOnly ? anchor : undefined}
          className="alignButton smartSnapButton"
          data-id={"smart-snap-" + i}
          disabled={disabled || !s.room?.online || reference == null}
          {...hint(
            "Smart Snap",
            master === i
              ? reference == null
                ? "Play exactly one other deck to move the master."
                : "Move the master to match deck " + letter(reference) + "."
              : master == null
                ? "Choose a tempo master first."
                : "Match this deck’s cues and play state to the tempo master.",
          )}
          aria-label={"Smart Snap on deck " + letter(i)}
          onClick={() => void begin(true)}
        >
          <Icon name="smartSnap" size={20} />
        </button>
      )}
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
      data-midi={"abcdefgh"[i] + ".memory"}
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
    d = s.view.board.decks[i];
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
            data-midi={"abcdefgh"[i] + (k ? ".next" : ".prev")}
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
      {!!d.length &&
        !disabled &&
        s.room?.online &&
        s.view.board.decks.some((other, n) => n !== i && other.length > 0) && (
          <Align
            key={s.view.board.decks.map((t) => t.rev + ":" + t.id).join("/")}
            {...props}
          />
        )}
      <button
        disabled={disabled || (looping && size < 0.125 - 1e-6)}
        data-id={"loop-in" + i}
        data-midi={"abcdefgh"[i] + ".loopin"}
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
          data-hint="Exit loop"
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
        data-midi={"abcdefgh"[i] + ".loopout"}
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
    </div>
  );
}
