import { sameTracks, triggerSnap } from "./snap-action";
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
  complain,
  send,
  HZ,
  issue,
  letter,
  mayUse,
  type Deck,
  type Side,
  type Song,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { MixContext } from "./mix-context";
import { SetAlignment } from "./align-wave";
import { landmarks, smartSnap, snapLeader } from "./smart-snap";
import { hint } from "./deck-hints";
import { stopNames } from "./markers";
import { phraseCall, phraseBeats } from "./call-positions";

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
        room,
      } = await send<Snapshot>("snapshot");
      if (ticket !== request.current || !anchor.current) return;
      if (!sameTracks(board, s.view.board)) return cancel();
      if (auto) {
        cancel();
        triggerSnap(board, room, i, songs, tags);
        return;
      }
      const sides = board.decks.flatMap((d, n) =>
        d.length ? [n as Side] : [],
      );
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
      function choose(lane: number, point: number) {
        if (ticket !== request.current) return;
        if (!first || first.lane === lane) {
          first = { lane, point };
          show();
          return;
        }
        cancel();
        align(
          sides[first.lane],
          sides[lane],
          marks[first.lane][first.point].at,
          marks[lane][point].at,
        );
      }
      function align(leader: Side, side: Side, at: number, value: number) {
        const ref = board.decks[leader],
          target = board.decks[side];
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
            value,
            align: { leader, id: ref.id, rev: ref.rev, at },
          },
        });
      }
      show();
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
            "Click two cues. The second deck jumps to match, even live. Esc cancels.",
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
          data-midi={
            s.deck_settings.snap_cue ? "abcdefgh"[i] + ".hold" : undefined
          }
          disabled={disabled || !s.room?.online || reference == null}
          {...hint(
            "Smart Snap",
            master === i
              ? reference == null
                ? "Play exactly one other deck to move the master"
                : "Move the master to match deck " + letter(reference)
              : undefined,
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
export function MemoryButton({
  i,
  d,
  disabled,
  id,
}: {
  i: Side;
  d: Pick<Deck, "id" | "rev">;
  disabled: boolean;
  id?: string;
}) {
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
      data-id={id ?? "memory-add" + i}
      data-midi={id ? undefined : "abcdefgh"[i] + ".memory"}
      aria-label={"Save memory cue on deck " + letter(i)}
      data-hint="Save memory cue"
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
  const { s, i, disabled } = props,
    d = s.view.board.decks[i];
  const stops = stopNames(s.deck_settings);
  const phrases = phraseCall(d, s.deck_settings);
  const looping = d.loop_out > d.loop_in,
    pin = d.jog?.pin;
  const size = ((d.loop_out - d.loop_in) * d.marks.bpm) / (HZ * 60);
  return (
    <div
      data-pointer-group="cue-loop"
      className="markPads"
      role="group"
      aria-label={"Markers and loop on deck " + letter(i)}
    >
      <MemoryButton key={d.id + "/" + d.rev} i={i} d={d} disabled={disabled} />
      {[false, true].map((forward) => {
        const action = phrases
          ? forward
            ? "Next phrase"
            : "Previous phrase"
          : forward
            ? "Next marker"
            : "Previous marker";
        const target =
          d.pos + ((forward ? 1 : -1) * phraseBeats * HZ * 60) / d.marks.bpm;
        const available = phrases ? target >= 0 && target < d.length : !!stops;
        const detail = phrases
          ? available
            ? "Jump 16 bars and stay on beat"
            : "No full phrase in that direction"
          : stops || "No stops selected";
        return (
          <button
            key={String(forward)}
            disabled={disabled || !d.length || !available}
            aria-label={action + " on deck " + letter(i)}
            data-midi={"abcdefgh"[i] + (forward ? ".next" : ".prev")}
            data-id={(forward ? "memory-next" : "memory-prev") + i}
            {...hint(action, detail)}
            onClick={() =>
              void issue("cues", {
                action: "adjacent",
                side: i,
                forward,
                id: d.id,
                rev: d.rev,
              })
            }
          >
            <Icon name="arrow" reverse={!forward} size={13} />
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
        data-hint={looping ? "Halve loop" : "Loop in"}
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
        data-hint={looping ? "Double loop" : "Loop out"}
        onClick={() => act(i, d, "loop_out")}
      >
        {looping ? "2×" : "Out"}
      </button>
    </div>
  );
}
