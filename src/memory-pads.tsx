import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  clock,
  issue,
  letter,
  type Deck,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { padColor, useCueActions } from "./deck-cue-menu";
import { CueSign } from "./cue-style";
import { Icon } from "./icons";
import { MemoryButton } from "./mark-call";
import { look, memoryCues, type Marker } from "./markers";
import { padNames } from "./pad-banks";
import { movePad } from "./pad-keys";
import { pressPlay, willPlay } from "./play-press";
import { sign } from "./wave-markers";
import { localStorage } from "./window-storage";
import "./memory-pads.css";

/** A playing deck stops at a memory cue and waits for Play, as in Rekordbox. */
const stopsAtCue: boolean = true;

/** Seven cues, and the button that saves one always in the last corner. */
const perPage = 7;

// The decks that show their memory cues here. A controller's pads and the
// saved pad mode of the deck stay as they are.
const saved = "selecta.memoryPads";
const listeners = new Set<() => void>();
let shown: string | undefined;
const read = () => (shown ??= localStorage.getItem(saved) ?? "");
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
/** While MIDI mapping is open, every deck shows the pads to map. */
export const MappingOpen = createContext(false);
export function useMemoryTab(i: Side) {
  const open = useSyncExternalStore(subscribe, () =>
    read().includes(String(i)),
  );
  return !useContext(MappingOpen) && open;
}
export function showMemory(i: Side, on: boolean) {
  if (read().includes(String(i)) === on) return;
  shown = on ? read() + i : read().replace(String(i), "");
  localStorage.setItem(saved, shown);
  listeners.forEach((fn) => fn());
}

export async function callMemory(
  s: Snapshot,
  i: Side,
  song: Song | undefined,
  m: Marker,
) {
  const { id, rev, marks } = s.view.board.decks[i];
  if (stopsAtCue && willPlay(s, i) && !(await pressPlay(s, i))) return;
  const deck = { side: i, id, rev };
  // A deck handed over in a room shows its loader's cues. The library here
  // does not hold them.
  if (song && "roomGrid" in song)
    return issue("control", {
      change: {
        ...deck,
        op: m.end == null ? "seek" : "cue_loop",
        value: m.at,
        loop_end: m.end,
        marks: { ...marks, cue: m.at },
      },
    });
  return issue("cues", { ...deck, action: "go", key: m.key });
}

/** With the index of the last cue the deck has reached, or −1. */
export function useMemoryList(song: Song | undefined, d: Deck) {
  const cues = useMemo(() => memoryCues(song, d.length), [song, d.length]);
  return { cues, reached: cues.findLastIndex((c) => c.at <= d.pos + 1) };
}

export function useMemoryPage(
  { id, rev }: Pick<Deck, "id" | "rev">,
  { cues: { length: count }, reached }: { cues: Marker[]; reached: number },
) {
  const host = useRef<HTMLDivElement>(null);
  const pages = Math.max(1, Math.ceil(count / perPage));
  const near = Math.floor(
    Math.max(0, Math.min(reached + 1, count - 1)) / perPage,
  );
  const [page, setPage] = useState(near);
  // Follow the deck, but never move a cue of the same track away under the
  // pointer. The page catches up when the pointer leaves.
  const track = id + "/" + rev;
  const followed = useRef({ track, near });
  const follow = () => {
    if (followed.current.near !== near || followed.current.track !== track)
      setPage(near);
    followed.current = { track, near };
  };
  useLayoutEffect(() => {
    if (
      followed.current.track !== track ||
      !host.current?.matches(".memory:hover")
    )
      follow();
  });
  const current = Math.min(page, pages - 1);
  return {
    host,
    leave: follow,
    page: current,
    pages,
    turn: () => setPage((current + 1) % pages),
  };
}

type Props = {
  i: Side;
  d: Pick<Deck, "id" | "rev" | "loop_in" | "loop_out" | "playing">;
  song?: Song;
  cues: Marker[];
  reached: number;
  page: number;
  locked: boolean;
  call: (m: Marker) => void;
};

export function MemoryKeys({
  i,
  d,
  song,
  cues,
  reached,
  page,
  locked,
  call,
}: Props) {
  const actions = useCueActions(i, song, d.rev, locked);
  const from = page * perPage;
  const near = ["current", "next"];
  return (
    <div data-pointer-group="memory-keys" className="bankKeys">
      {cues.slice(from, from + perPage).map((m, n) => {
        const what = m.name || (m.end == null ? "Memory cue" : "Loop");
        const time = clock(m.at, true);
        const hint = `${stopsAtCue && d.playing ? "Pause at" : "Go to"} ${what} · ${time}`;
        return (
          <div className="memoryPad" key={m.key} style={padColor(m)}>
            <button
              type="button"
              data-id={"memory-" + i + "-" + n}
              data-near={near[from + n - reached]}
              aria-current={from + n === reached || undefined}
              aria-pressed={
                m.end == null
                  ? undefined
                  : d.loop_in === m.at && d.loop_out === m.end
              }
              aria-label={"Deck " + letter(i) + " · " + hint}
              data-hint={hint}
              disabled={locked}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                actions?.(e, { cue: m.at });
              }}
              onKeyDown={(e) => {
                if (e.repeat && (e.key === "Enter" || e.key === " "))
                  e.preventDefault();
                else movePad(e, n);
              }}
              onPointerDown={(e) => {
                if (e.button === 0 && e.isPrimary) call(m);
              }}
              onClick={(e) => {
                if (!e.detail) call(m);
              }}
            >
              <CueSign art={look(m)} text={sign(m)} />
              <span className={m.name ? undefined : "memoryTime"}>
                {m.name || clock(m.at)}
              </span>
            </button>
            {actions && (
              <button
                type="button"
                className="memoryRemove"
                data-id={"memory-remove-" + i + "-" + n}
                aria-label={"Remove " + what + " at " + time}
                data-hint="Remove"
                data-agent-confirm
                onClick={(e) => actions(e, { cue: m.at, remove: m.key })}
              >
                <Icon name="close" size={10} />
              </button>
            )}
          </div>
        );
      })}
      <div className="memoryPad">
        <MemoryButton
          key={d.id + "/" + d.rev}
          i={i}
          d={d}
          disabled={locked}
          id={"memory-" + i + "-7"}
        />
      </div>
    </div>
  );
}

export function MemoryPage({
  i,
  page,
  pages,
  turn,
  children = page + 1,
}: {
  i: Side;
  page: number;
  pages: number;
  turn: () => void;
  children?: ReactNode;
}) {
  const where = `page ${page + 1} of ${pages}`;
  return (
    <button
      type="button"
      className="padPage"
      data-id={"memory-page-" + i}
      disabled={pages < 2}
      aria-label={"Deck " + letter(i) + " memory cues, " + where}
      data-hint={"Memory cues " + where + " · next page"}
      onClick={turn}
    >
      {children}
    </button>
  );
}

/** The same list beside the other pads of a wide deck. */
export function MemoryQuick(props: Omit<Props, "page">) {
  const { i, d } = props;
  const { host, leave, page, pages, turn } = useMemoryPage(d, props);
  return (
    <div
      ref={host}
      onPointerLeave={leave}
      className="quickBank memory"
      data-pointer-group="quick-memory"
      role="group"
      aria-label={padNames.memory + " on deck " + letter(i)}
    >
      <div className="bankCaption">
        {padNames.memory}
        {pages > 1 && (
          <MemoryPage i={i} page={page} pages={pages} turn={turn}>
            {page + 1}/{pages}
          </MemoryPage>
        )}
      </div>
      <MemoryKeys {...props} page={page} />
    </div>
  );
}
