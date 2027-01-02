import { useVisibleSides } from "./deck-count";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  act,
  issue,
  knownBpm,
  cssSide,
  letter,
  type Board,
  type Side,
  type Song,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import type { Layout } from "./layout";
import { tempo } from "./music";
import { hint, placeCard } from "./deck-hints";

type Props = {
  s: Snapshot;
  i: Side;
  songs: (Song | undefined)[];
  disabled: boolean;
};

type Picked = { side: Side; rev: number; master?: Side };

function tempoSource(board: Board, i: Side, leaders: Side[], picked?: Picked) {
  const master = board.tempo_master;
  const d = board.decks[i];
  const pinned =
    picked &&
    picked.master === master &&
    leaders.includes(picked.side) &&
    board.decks[picked.side].rev === picked.rev;
  return d.sync ? d.leader : pinned ? picked.side : (master ?? i);
}

function useFollow({ s, i }: Props) {
  const board = s.view.board;
  const d = board.decks[i];
  const master = board.tempo_master;
  const current = master === i;
  const sides = useVisibleSides();
  const leaders = sides.filter(
    (j) =>
      j !== i &&
      board.decks[j].length &&
      (!board.decks[j].sync || board.decks[j].leader === j),
  );
  const [picked, choose] = useState<Picked>();
  const source = tempoSource(board, i, leaders, picked);
  const leading = board.decks.some(
    (f, j) => i !== j && f.sync && f.leader === i,
  );
  const target = !d.length || i === source ? "" : letter(source);
  const why = !d.length
    ? "Load a track on this deck first."
    : leading && !current
      ? "Another deck follows this one. Change its source first."
      : "";
  const canPick = leaders.length > 0 && !leading;
  return {
    board,
    d,
    master,
    current,
    source,
    target,
    canPick,
    why,
    leaders,
    choose,
  };
}

function useTempoMenu(leaders: Side[], available: boolean) {
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const enabled = open && available;
  const close = () => {
    setOpen(false);
    anchor.current?.focus({ preventScroll: true });
  };
  const options = () =>
    Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitemradio"]',
      ) ?? [],
    );
  const choices = leaders.join(",");
  useLayoutEffect(() => {
    if (!enabled || !menu.current || !anchor.current) return;
    placeCard(menu.current, anchor.current.parentElement ?? anchor.current);
    const buttons = options();
    (
      buttons.find((el) => el.getAttribute("aria-checked") === "true") ??
      buttons[0]
    )?.focus({ preventScroll: true });
  }, [enabled, choices]);
  useEffect(() => {
    if (!open) return;
    const dismiss = () => setOpen(false);
    if (!enabled) {
      dismiss();
      return;
    }
    const outside = (e: Event) => {
      const t = e.target;
      if (
        t instanceof Node &&
        !menu.current?.contains(t) &&
        !anchor.current?.contains(t)
      )
        dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [open, enabled]);
  function key(e: KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "Tab") {
      close();
      return;
    }
    const items = options(),
      count = items.length;
    const here = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? count - 1
          : e.key === "ArrowUp"
            ? (here - 1 + count) % count
            : e.key === "ArrowDown"
              ? (here + 1) % count
              : -1;
    if (next >= 0) {
      e.preventDefault();
      items[next]?.focus({ preventScroll: true });
    }
  }
  return { anchor, menu, open, setOpen, enabled, close, key };
}

function syncHint(
  { board, d, source, current, target, why }: ReturnType<typeof useFollow>,
  songs: Props["songs"],
) {
  if (d.loose && !why) return hint("Back on the beat", "");
  return hint(
    d.sync ? "Turn off Sync" : "Beat sync",
    why ||
      (d.sync || (current && !target)
        ? undefined
        : "Match " +
          (songs[source]?.title || "deck " + target) +
          " at " +
          tempo(knownBpm(board, source)) +
          " BPM"),
  );
}

function syncLabel(i: Side, { d, target }: ReturnType<typeof useFollow>) {
  const state = d.loose ? " sync off the beat" : d.sync ? " sync on" : " sync";
  return "Deck " + letter(i) + state + (target ? " to deck " + target : "");
}

function Follow(props: Props) {
  const { i, songs, disabled } = props;
  const follow = useFollow(props);
  const { board, d, master, leaders, source, target, why, canPick, choose } =
    follow;
  const { anchor, menu, open, setOpen, enabled, close, key } = useTempoMenu(
    leaders,
    !disabled && !why && canPick,
  );
  function syncTo(j: Side) {
    return issue("control", {
      change: {
        side: i,
        id: d.id,
        rev: d.rev,
        op: "sync",
        value: j === master ? 1 : 2 + j,
        source_rev: board.decks[j].rev,
      },
    });
  }
  return (
    <div className={"follow" + (d.loose ? " lit loose" : d.sync ? " lit" : "")}>
      <button
        className="syncSwitch"
        aria-pressed={d.loose ? "mixed" : d.sync}
        data-midi={"abcdefgh"[i] + ".sync"}
        data-id={"sync" + i}
        disabled={disabled || !!why}
        aria-label={syncLabel(i, follow)}
        {...syncHint(follow, songs)}
        onClick={() => {
          if (d.sync && !d.loose) {
            choose(undefined);
            void act(i, d, "sync", 0);
          } else void syncTo(source);
        }}
      >
        <span>Sync{target && <span className="toDeck">{target}</span>}</span>
      </button>
      {canPick && (
        <button
          ref={anchor}
          className="sourceButton"
          data-id={"source" + i}
          disabled={disabled || !!why}
          aria-label={"Choose tempo source for deck " + letter(i)}
          aria-haspopup="menu"
          aria-expanded={enabled}
          {...hint("Choose tempo source", why || "")}
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.stopPropagation();
              e.preventDefault();
              setOpen(true);
            }
          }}
        >
          <Icon name="down" size={13} />
        </button>
      )}
      {enabled &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            onKeyDown={key}
            className="tempoMenu"
            aria-label={"Tempo source for deck " + letter(i)}
          >
            <strong>Tempo source for deck {letter(i)}</strong>
            {leaders.map((j) => (
              <button
                key={j}
                data-id={"follow" + i + "-" + j}
                role="menuitemradio"
                aria-checked={source === j}
                className={cssSide(j)}
                onClick={() => {
                  choose(
                    j === master
                      ? undefined
                      : { side: j, rev: board.decks[j].rev, master },
                  );
                  if (d.sync && j !== source) void syncTo(j);
                  close();
                }}
              >
                <b>{letter(j)}</b>
                <span>
                  {j === master && <strong>Master · </strong>}
                  {songs[j]?.title || "Deck " + letter(j)}
                </span>
                <span>{tempo(knownBpm(board, j))} BPM</span>
                {source === j && <Icon name="check" size={16} />}
              </button>
            ))}
            {d.sync && <p>Changes the tempo now</p>}
          </div>,
          document.body,
        )}
    </div>
  );
}

function KeyLock({ s, i, disabled }: Props) {
  const d = s.view.board.decks[i];
  const name = letter(i);
  const shift = d.key_shift;
  return (
    <button
      disabled={disabled}
      className={"lockSwitch" + (d.lock ? " lit" : "")}
      aria-label={"Key lock " + name}
      aria-pressed={d.lock}
      data-midi={"abcdefgh"[i] + ".lock"}
      data-id={"lock" + i}
      onClick={() => act(i, d, "lock", d.lock ? 0 : 1)}
      {...hint(
        "Key lock",
        shift ? "Shifted " + shift + " semitones. Turn off to reset." : "",
      )}
    >
      <span>Key lock</span>
    </button>
  );
}

export function TimingTools({
  layout,
  quant,
  setQuant,
  ...props
}: Props & { layout: Layout; quant: boolean; setQuant: () => void }) {
  const { i, s } = props;
  const d = s.view.board.decks[i];
  const name = letter(i);
  const quantize = layout.quantize || quant;
  const masterRow = layout.sync || quantize;
  const toggles = layout.sync || layout.keyLock;
  if (!masterRow && !toggles) return null;
  return (
    <div data-pointer-group="tempo-tools" className="helpers">
      {masterRow && (
        <div className="masterRow">
          {layout.sync && (
            <button
              type="button"
              disabled={props.disabled}
              className="tempoMaster"
              data-midi={"abcdefgh"[i] + ".syncmaster"}
              data-id={"master-deck" + i}
              aria-pressed={s.view.board.tempo_master === i}
              aria-label={"Deck " + name + " tempo master"}
              data-hint={
                s.view.board.tempo_master === i
                  ? "Tempo master"
                  : "Set tempo master"
              }
              onClick={() => act(i, d, "tempo_master", 1)}
            >
              <span>Master</span>
            </button>
          )}
          {quantize && (
            <button
              disabled={props.disabled}
              aria-label={"Quantize " + name}
              className={"lockSwitch beatSnap" + (quant ? " lit" : "")}
              data-midi={"abcdefgh"[i] + ".quantize"}
              data-id={"quant" + i}
              data-hint="Quantize"
              aria-pressed={quant}
              onClick={setQuant}
            >
              <span>
                Q<i>uantize</i>
              </span>
            </button>
          )}
        </div>
      )}
      {toggles && (
        <div className="tempoToggles">
          {layout.sync && <Follow key={d.id + "." + d.rev} {...props} />}
          {layout.keyLock && <KeyLock {...props} />}
        </div>
      )}
    </div>
  );
}
