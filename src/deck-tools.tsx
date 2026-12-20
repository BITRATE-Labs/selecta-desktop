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
  bpm,
  cssSide,
  letter,
  sides,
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

function Follow({ s, i, songs, disabled }: Props) {
  const board = s.view.board;
  const d = board.decks[i];
  const master = board.tempo_master;
  const current = master === i;
  const leaders = sides.filter(
    (j) =>
      j !== i &&
      board.decks[j].length &&
      (!board.decks[j].sync || board.decks[j].leader === j),
  );
  const [picked, choose] = useState<{
    side: Side;
    rev: number;
    master?: Side;
  }>();
  const pinned =
    picked &&
    picked.master === master &&
    leaders.includes(picked.side) &&
    board.decks[picked.side].rev === picked.rev;
  const source = d.sync ? d.leader : pinned ? picked.side : (master ?? i);
  const label = "Deck " + letter(i);
  const leading = board.decks.some(
    (f, j) => i !== j && f.sync && f.leader === i,
  );
  const target = !d.length || i === source ? "" : letter(source);
  const why = !d.length
    ? "Load a track on this deck first."
    : leading && !current
      ? "Another deck follows this one. Make it Master or choose a new source there first."
      : "";
  const canPick = leaders.length > 0 && !leading;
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
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const enabled = open && !disabled && !why && canPick;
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
  return (
    <div className={"follow" + (d.sync ? " lit" : "")}>
      <button
        className="syncSwitch"
        aria-pressed={d.sync}
        data-midi={"abcd"[i] + ".sync"}
        data-id={"sync" + i}
        disabled={disabled || !!why}
        aria-label={
          label +
          (d.sync ? " sync on" : " sync") +
          (target ? " to deck " + target : "")
        }
        {...hint(
          d.sync ? "Turn off Sync" : "Beat sync",
          why ||
            (current && !target
              ? d.sync
                ? "Keep setting the tempo without following the next master."
                : "This deck sets the tempo. Turn on Sync to follow the next master when you hand over."
              : d.sync
                ? "Keep the current tempo and release this deck from Sync."
                : "Match " +
                  (songs[source]?.title || "deck " + target) +
                  " at " +
                  tempo(bpm(board, source)) +
                  " BPM. " +
                  (d.playing && board.decks[source].playing
                    ? "Align the nearest beats."
                    : "Your cue stays in place.")),
        )}
        onClick={() => {
          if (d.sync) {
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
          {...hint(
            "Choose tempo source",
            why || "Pick which deck to follow by title and BPM.",
          )}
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
                <span>{tempo(bpm(board, j))} BPM</span>
                {source === j && <Icon name="check" size={16} />}
              </button>
            ))}
            <p>
              {d.sync
                ? "Sync is on. Choosing a deck changes tempo now."
                : "Choose a deck, then press Sync to match its tempo."}
            </p>
          </div>,
          document.body,
        )}
    </div>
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
  if (!layout.sync && !layout.keyLock && !layout.quantize && !quant)
    return null;
  const shift = d.key_shift;
  return (
    <div className="helpers">
      {(layout.sync || layout.quantize || quant) && (
        <div className="masterRow">
          {layout.sync && (
            <button
              type="button"
              disabled={props.disabled}
              className="tempoMaster"
              data-midi={"abcd"[i] + ".syncmaster"}
              data-id={"master-deck" + i}
              aria-pressed={s.view.board.tempo_master === i}
              aria-label={"Deck " + name + " tempo master"}
              {...hint(
                s.view.board.tempo_master === i
                  ? "Tempo master"
                  : "Set tempo master",
                s.view.board.tempo_master === i
                  ? "Synced decks follow this tempo. Choose Master on another deck to switch."
                  : "Make deck " + name + " the tempo source for Sync.",
              )}
              onClick={() => act(i, d, "tempo_master", 1)}
            >
              <span>Master</span>
            </button>
          )}
          {(layout.quantize || quant) && (
            <button
              disabled={props.disabled}
              aria-label={"Quantize " + name}
              className={"beatSnap" + (quant ? " on" : "")}
              data-midi={"abcd"[i] + ".quantize"}
              data-id={"quant" + i}
              {...hint(
                "Quantize",
                "Wait for the next beat after Play, Pause, a fader key or a bass swap.",
              )}
              aria-pressed={quant}
              onClick={setQuant}
            >
              <Icon name="snap" size={15} />
            </button>
          )}
        </div>
      )}
      {(layout.sync || layout.keyLock) && (
        <div className="tempoToggles">
          {layout.sync && <Follow key={d.id + "." + d.rev} {...props} />}
          {layout.keyLock && (
            <button
              disabled={props.disabled}
              className={"lockSwitch" + (d.lock ? " lit" : "")}
              aria-label={"Key lock " + name}
              aria-pressed={d.lock}
              data-midi={"abcd"[i] + ".lock"}
              data-id={"lock" + i}
              onClick={() => act(i, d, "lock", d.lock ? 0 : 1)}
              {...hint(
                "Key lock",
                shift
                  ? "Shifted " + shift + " semitones. Turn off to reset."
                  : "Keep the musical key steady when you change tempo.",
              )}
            >
              <span>Key lock</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
