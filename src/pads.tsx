import { useHotPads } from "./deck-cue-menu";
import { padFace } from "./pad-face";
import { useJumpHints } from "./navigation-hints";
import {
  useContext,
  type CSSProperties,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type Side,
  type Song,
  type Snapshot,
  type Library,
  issue,
  send,
  blank,
  letter,
  mayAsk,
  mayUse,
} from "./api";
import {
  padPayload,
  standardJumps,
  alternateJumps,
  type PadBank,
} from "./music";
import { deckLoad } from "./deck-state";
import { Icon } from "./icons";
import { OpenSampler } from "./sample-editor";
import { Pop } from "./widgets";

import { moreBanks, padNames, visibleBanks } from "./pad-banks";
import { PadTabsEditor, usePadTabs } from "./pad-tabs";

const labels: Record<PadBank, string[]> = {
  jump: ["Jump", "Jump", "Jmp", "J"],
  hot: ["Hot Cue", "Hot", "Hot", "H"],
  loop: ["Loop", "Loop", "Lp", "L"],
  sampler: ["Sampler", "Smpl", "Sm", "S"],
  fx: ["Pad FX 1", "FX 1", "F1", "1"],
  fx2: ["Pad FX 2", "FX 2", "F2", "2"],
  keyboard: ["Keyboard", "Keys", "Kb", "K"],
  key: ["Key shift", "Shift", "Key", "±"],
};
function BankModes({
  tabs,
  visible,
  i,
  bank,
  page,
  noPads,
  locked,
  config,
}: {
  tabs: readonly PadBank[];
  visible: readonly PadBank[];
  i: Side;
  bank: PadBank;
  page: number;
  noPads: boolean;
  locked: boolean;
  config: () => void;
}) {
  const [editing, edit] = useState(false);
  const sampler = bank === "sampler";
  return (
    <div data-pointer-group="pad-modes" className="bankModes">
      {visible.map((k) => (
        <button
          key={k}
          className="bankTab"
          data-bank={k}
          type="button"
          data-midi={"abcdefgh"[i] + ".bank" + k}
          data-id={"mode-" + i + "-" + k}
          disabled={noPads}
          aria-pressed={bank === k}
          aria-label={padNames[k] + " pads on deck " + letter(i)}
          data-hint={padNames[k] + (k === "loop" ? " · lengths in beats" : "")}
          onClick={() => issue("bank", { side: i, bank: k })}
        >
          {labels[k].map((name, n) => (
            <span key={n}>{name}</span>
          ))}
        </button>
      ))}
      <label className="moreBanks" data-hint="More pad modes and tab settings">
        <Icon name="dots" size={13} />
        <select
          aria-label={"Pad mode on deck " + letter(i)}
          value=""
          data-id={"pad-mode-" + i}
          disabled={noPads}
          onChange={(e) => {
            const mode = e.target.value;
            if (mode === "customize") edit(true);
            else if (mode) issue("bank", { side: i, bank: mode, page: 0 });
          }}
        >
          <option value="" disabled hidden>
            More pad modes
          </option>
          {moreBanks(tabs).map((key) => (
            <option key={key} value={key}>
              {padNames[key]}
            </option>
          ))}
          <option value="customize">Customize tabs…</option>
        </select>
      </label>
      {editing && <PadTabsEditor close={() => edit(false)} />}
      <button
        className="padPage"
        data-midi={"abcdefgh"[i] + ".pageflip"}
        data-id={"page-" + i}
        disabled={noPads}
        aria-label={
          "Deck " +
          letter(i) +
          " pad page " +
          (page + 1) +
          ", switch to page " +
          (2 - page)
        }
        data-hint={"Pad page " + (page + 1) + " of 2 · switch page"}
        onClick={() => issue("bank", { side: i, bank, page: 1 - page })}
      >
        {page + 1}
      </button>
      <button
        className="bankOptions"
        data-id={"pad-options-" + i}
        disabled={locked}
        data-hint={
          sampler
            ? "Edit samples, level and cue"
            : bank === "jump"
              ? "Edit the eight beat jumps"
              : "Manage cues and loops"
        }
        aria-label={
          sampler
            ? "Edit samples, level and cue"
            : bank === "jump"
              ? "Edit beat jump pads"
              : "Open cues and loops"
        }
        onClick={config}
      >
        <Icon
          name={bank === "jump" ? "settings" : sampler ? "cut" : "mark"}
          size={13}
        />
      </button>
    </div>
  );
}
export function PerformancePads({
  s,
  i,
  song,
  jumps,
  settings,
  cues,
}: {
  s: Snapshot;
  i: Side;
  song?: Song;
  jumps: number[];
  settings: (page: number) => void;
  cues: () => void;
}) {
  const d = s.view.board.decks[i],
    bank = s.pads.banks[i],
    page = s.pads.pages[i],
    flash = s.pads.flash[i];
  const tabs = usePadTabs();
  const visible = visibleBanks(tabs, bank);
  const shifted = !!s.pads.shift[i] && !s.review;
  const locked = !mayUse(d, s);
  // A listener's press on a pad first asks to join.
  const noPads = locked && !mayAsk(d, s);
  const padProps = useHotPads(i, song, d.rev, locked || !!s.review);
  useJumpHints(i, bank === "jump" && !noPads, jumps, shifted);
  const [hit, light] = useState(0);
  useEffect(() => {
    if (!flash) return;
    const a = window.requestAnimationFrame(() => light(flash % 16));
    const b = window.setTimeout(() => light(0), 155);
    return () => {
      cancelAnimationFrame(a);
      clearTimeout(b);
    };
  }, [flash]);
  const editSample = useContext(OpenSampler);
  const open = (pad: number) =>
    editSample?.({
      pad,
      deck: i,
      id: song && !song.remote ? song.id : undefined,
      at: d.pos,
    });
  const sampler = bank === "sampler";
  const config =
    bank === "jump"
      ? () => settings(page)
      : sampler
        ? () => open(page * 8)
        : cues;
  const momentary = bank === "fx" || bank === "fx2" || bank === "keyboard";
  // A hot cue waits for its track, as Play does.
  const waits = bank === "hot" && d.id !== blank && !deckLoad(s, i).error;
  const canPress = (hot?: unknown) =>
    (sampler || !!d.length || (waits && !!hot)) && !noPads && !s.review;
  const releases = useRef(new Map<number, () => void>());
  function release(index: number) {
    releases.current.get(index)?.();
    releases.current.delete(index);
  }
  useEffect(() => {
    const active = releases.current;
    const end = () => {
      for (const fn of active.values()) fn();
      active.clear();
    };
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("blur", end);
      end();
    };
  }, [bank, page, i, d.id, d.rev, locked]);
  return (
    <div
      data-pointer-group="pads"
      style={{ "--pad-count": visible.length } as CSSProperties}
      className={"bank " + bank + (shifted ? " shifted" : "")}
      onContextMenu={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!locked && !s.review) config();
      }}
    >
      <BankModes
        tabs={tabs}
        visible={visible}
        i={i}
        bank={bank}
        page={page}
        noPads={noPads}
        locked={locked}
        config={config}
      />
      <div data-pointer-group="pad-keys" className="bankKeys">
        {jumps.map((value, index) => {
          const n = index + page * 8;
          const { assigned, hot, selected, short, hint } = padFace(
            s,
            i,
            song,
            value,
            index,
            shifted,
          );
          const art = hot?.look;
          const pad = padProps(hot);
          const press = (shift = false) => {
            if (canPress(hot) && !releases.current.has(index)) {
              if (sampler && !assigned) {
                if (!shift && !shifted && !locked) open(n);
                return;
              }
              const payload = padPayload(i, d, bank, index, page);
              issue("pad", { ...payload, shift: shift || shifted });
              if (momentary)
                releases.current.set(index, () => {
                  issue("pad", { ...payload, down: false });
                });
            }
          };
          return (
            <button
              key={index}
              type="button"
              data-midi={"abcdefgh"[i] + ".padhold" + (index + 1)}
              data-id={"pad-" + i + "-" + index}
              disabled={!canPress(hot)}
              onContextMenu={
                sampler && !locked
                  ? (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      open(n);
                    }
                  : pad.onContextMenu
              }
              aria-pressed={selected}
              onBlur={() => release(index)}
              onKeyUp={(e) => {
                if (momentary && (e.key === " " || e.key === "Enter")) {
                  e.preventDefault();
                  release(index);
                }
              }}
              aria-label={
                "Deck " + letter(i) + " · pad " + (index + 1) + " · " + hint
              }
              data-hint={hint}
              style={pad.style}
              onKeyDown={(e) => {
                const delta: Record<string, number> = {
                  ArrowUp: -4,
                  ArrowDown: 4,
                  ArrowLeft: -1,
                  ArrowRight: 1,
                };
                if (e.repeat && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  return;
                }
                if (momentary && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  press();
                  return;
                }
                if (!(e.key in delta)) return;
                e.stopPropagation();
                e.preventDefault();
                const next = index + delta[e.key];
                if (
                  next < 0 ||
                  next >= 8 ||
                  (Math.abs(delta[e.key]) === 1 &&
                    Math.floor(next / 4) !== Math.floor(index / 4))
                )
                  return;
                const pads =
                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                    "button",
                  );
                pads?.[next]?.focus();
              }}
              className={[
                selected || hot ? "assigned" : "",
                sampler && assigned ? "customHit" : "",
                hit === index + 1 ? "hit" : "",
              ].join(" ")}
              onPointerDown={(e) => {
                if (e.button === 0 && e.isPrimary) {
                  if (momentary) e.currentTarget.setPointerCapture(e.pointerId);
                  press(e.shiftKey);
                }
              }}
              onPointerUp={() => release(index)}
              onPointerCancel={() => release(index)}
              onLostPointerCapture={() => release(index)}
              onClick={(e) => {
                if (!e.detail) {
                  press(e.shiftKey);
                  if (momentary) release(index);
                }
              }}
            >
              {bank === "hot" && <small>{n + 1}</small>}
              {art && art.icon !== "mark" && <Icon name={art.icon} size={13} />}
              {short === "+" ? <Icon name="plus" /> : <span>{short}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function JumpSetup({
  lib,
  close,
  initial = 0,
}: {
  lib: Library;
  close: () => void;
  initial?: number;
}) {
  const [page, switchPage] = useState(initial);
  const [all, change] = useState([
    (lib.catalog?.jumps ?? standardJumps).map(String),
    (lib.catalog?.jumps2 ?? alternateJumps).map(String),
  ]);
  const pads = all[page],
    set = (v: string[]) => change(all.map((p, i) => (i === page ? v : p))),
    [error, warn] = useState("");
  return (
    <Pop title="Beat jump pads" close={close}>
      <form
        className="jumpSetup"
        onSubmit={(e) => {
          e.preventDefault();
          const [jumps, jumps2] = all.map((p) => p.map(Number));
          if (
            [...jumps, ...jumps2].some(
              (n) => !Number.isInteger(n) || !n || Math.abs(n) > 512,
            )
          ) {
            warn("Use whole beats from −512 to 512, excluding zero.");
            return;
          }
          send("pads", { jumps, jumps2 })
            .then(close)
            .catch((e) => warn(String(e)));
        }}
      >
        <nav className="editPages" aria-label="Beat jump pages">
          {[0, 1].map((n) => (
            <button
              key={n}
              type="button"
              data-id={"jump-page-" + n}
              aria-pressed={n === page}
              onClick={() => switchPage(n)}
            >
              Page {n + 1}
            </button>
          ))}
        </nav>
        <div>
          {pads.map((p, i) => (
            <label key={i}>
              Pad {i + 1}
              <input
                type="number"
                aria-label={"Pad " + (i + 1) + " beats"}
                value={p}
                required
                step={1}
                min={-512}
                max={512}
                onChange={(e) =>
                  set(pads.map((v, k) => (k === i ? e.target.value : v)))
                }
              />
            </label>
          ))}
        </div>
        {error && <p className="bad">{error}</p>}
        <div className="line">
          <button
            type="button"
            onClick={() =>
              set((page ? alternateJumps : standardJumps).map(String))
            }
          >
            <Icon name="reset" /> Reset
          </button>
          <span className="grow" />
          <button data-id="save-pads" className="primary">
            Save jumps
          </button>
        </div>
      </form>
    </Pop>
  );
}
