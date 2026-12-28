// The desktop listener and the radio page share the same audible mix,
// overview and clock. A muted deck never enters the list.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Heard,
  labelled,
  lanePosition,
  RULE,
  type Channel,
  type HeardTrack,
} from "./heard";
import { showPicture, type WatchPicture } from "./listen-picture";
import { now } from "./transport-view";
import "./listen-waves.css";

export type Heading = Channel & { pos: number; length: number };
export type ListenSource = {
  read: (t: number) => { decks: Heading[]; master: number } | undefined;
  song: (id: string) => Parameters<typeof labelled>[0];
  watch: WatchPicture;
};

type Row = Pick<HeardTrack, "id" | "label" | "color"> &
  ReturnType<typeof labelled>;
const say = (r: Row) =>
  r.label + ": " + r.title + (r.artist ? " by " + r.artist : "");
const messages = {
  joining: "Waiting for the mix…",
  quiet: "Waiting for music",
  music: "Live audio",
};

function Track({
  row,
  watch,
  lanes,
}: {
  row: Row;
  watch: WatchPicture;
  lanes: Map<string, HTMLElement>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { id, color } = row;
  const attach = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      lanes.set(id, node);
      return () => void lanes.delete(id);
    },
    [lanes, id],
  );
  useEffect(
    () => showPicture(canvas.current!, id, color, watch),
    [id, color, watch],
  );
  return (
    <div
      className="listenTrack"
      ref={attach}
      style={{ "--tone": color } as React.CSSProperties}
    >
      <div className="listenTrackHead">
        <strong dir="auto">{row.title}</strong>
        <span className="listenLabel">{row.label}</span>
        {row.artist && <bdi>{row.artist}</bdi>}
        <span className="listenTimes">
          <span className="listenElapsed" />
          <span className="listenDuration" />
        </span>
      </div>
      <div className="listenStrip" aria-hidden>
        <canvas ref={canvas} />
        <div className="listenPast" />
      </div>
    </div>
  );
}

function progress(node: HTMLElement, k: HeardTrack, d?: Heading) {
  const opacity = Math.max(0.02, k.grow).toFixed(2);
  if (Number(node.style.opacity) !== Number(opacity))
    node.style.opacity = opacity;
  // Keep the last actual time when this deck is ejected or replaced.
  if (d?.id !== k.id) return;
  const { progress, elapsed, duration } = lanePosition(d.pos, d.length);
  const place = Math.round(progress * 10000) / 100 + "%";
  if (node.style.getPropertyValue("--at") !== place)
    node.style.setProperty("--at", place);
  const time = node.querySelector(".listenElapsed")!;
  if (time.textContent !== elapsed) time.textContent = elapsed;
  const end = node.querySelector(".listenDuration")!;
  if (end.textContent !== duration) end.textContent = duration;
  // Activity follows the mix. The waveform and its scale stay fixed.
  const level = String(Math.round(16 * k.size) / 16);
  if (node.style.getPropertyValue("--level") !== level)
    node.style.setProperty("--level", level);
}

function sameRows(shown: Row[], next: Row[]) {
  return (
    next.length === shown.length &&
    next.every((r, i) => {
      const old = shown[i];
      return (
        old.id === r.id &&
        old.label === r.label &&
        old.color === r.color &&
        old.title === r.title &&
        old.artist === r.artist
      );
    })
  );
}

export function ListenWaves(source: ListenSource) {
  const [lanes] = useState(() => new Map<string, HTMLElement>());
  const latest = useRef(source);
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState<keyof typeof messages>("joining");
  const [spoken, speak] = useState("");
  useLayoutEffect(() => {
    latest.current = source;
  });
  const watch = useCallback<WatchPicture>(
    (...args) => latest.current.watch(...args),
    [],
  );

  useEffect(() => {
    const heard = new Heard();
    let silent: Heading[] = [];
    let mood: keyof typeof messages = "joining";
    let shown: Row[] = [];
    let timer = 0,
      empty = now(),
      loud = empty;
    function tell(next: Row[]) {
      if (sameRows(shown, next)) return;
      const old = shown.map(say);
      const fresh = next.map(say).filter((x) => !old.includes(x));
      if (fresh.length || !next.length) speak(fresh.join(". "));
      shown = next;
      setRows(next);
    }
    function updateNote(t: number, master: number | undefined) {
      if (shown.length || master === undefined) empty = loud = t;
      if (master !== undefined && master > RULE.on) loud = t;
      if (shown.length) return;
      let state = mood;
      if (master === undefined) state = "joining";
      else if (t - loud > 1500) state = "quiet";
      else if (t - empty > 1500) state = "music";
      if (state !== mood) setNote((mood = state));
    }
    function step() {
      const t = now();
      const sound = latest.current.read(t);
      if (sound) silent = sound.decks.map((d) => ({ ...d, level: 0 }));
      heard.step(sound?.decks ?? silent, sound?.master ?? 0, t);
      const next: Row[] = [];
      for (const [id, k] of heard.tracks) {
        const node = lanes.get(id);
        if (node) progress(node, k, sound?.decks[k.deck]);
        // Refresh privacy as well as spelling, including on the way out.
        next.push({
          id,
          color: k.color,
          label: k.label,
          ...labelled(latest.current.song(id)),
        });
      }
      tell(next);
      updateNote(t, sound?.master);
      timer = window.setTimeout(step, shown.length ? 50 : 100);
    }
    function wake() {
      window.clearTimeout(timer);
      if (!document.hidden) step();
    }
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [lanes]);

  return (
    <div
      className="listenWaves"
      data-id="listen-waves"
      data-count={rows.length}
    >
      {rows.map((row) => (
        <Track key={row.id} row={row} watch={watch} lanes={lanes} />
      ))}
      {!rows.length && (
        <p className="listenNote" role="status">
          {messages[note]}
        </p>
      )}
      <p className="spoken" aria-live="polite">
        {spoken}
      </p>
    </div>
  );
}
