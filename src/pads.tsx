import { cueColors } from "./cue-art";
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
  clock,
  issue,
  send,
  complain,
  HZ,
  letter,
  mayUse,
} from "./api";
import {
  hotCue,
  padPayload,
  standardJumps,
  alternateJumps,
  type PadBank,
  keyboardNotes as notes,
  padEffects,
} from "./music";
import { Icon } from "./icons";
import { OpenSampler } from "./sample-editor";
import { Pop } from "./widgets";

export const padNames: Record<PadBank, string> = {
  jump: "Beat jump",
  hot: "Hot cue",
  loop: "Loop",
  fx: "Pad FX 1",
  fx2: "Pad FX 2",
  keyboard: "Keyboard",
  key: "Key shift",
  sampler: "Sampler",
};

const banks = ["jump", "hot", "loop", "sampler"] as const;
const compactNames = {
  jump: "Jump",
  hot: "Hot Cue",
  loop: "Loop",
  sampler: "Smpl",
};
const sign = (n: number) => (n > 0 ? "+" + n : "−" + Math.abs(n));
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
  const shifted = !!s.pads.shift[i] && !s.review;
  const locked = !mayUse(d, s);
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
  const activeLoop = d.loop_out > d.loop_in;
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
  const complex = bank !== "jump" && bank !== "hot" && bank !== "loop";
  const momentary = bank === "fx" || bank === "fx2" || bank === "keyboard";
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
      className={"bank " + bank + (shifted ? " shifted" : "")}
      onContextMenu={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!locked && !s.review) config();
      }}
    >
      <div className={"bankModes" + (complex && !sampler ? " extra" : "")}>
        {(!complex || sampler) &&
          banks.map((k) => (
            <button
              key={k}
              className={k === "sampler" ? "samplerMode" : undefined}
              type="button"
              data-midi={"abcdefgh"[i] + ".bank" + k}
              data-id={"mode-" + i + "-" + k}
              disabled={locked}
              aria-pressed={bank === k}
              aria-label={padNames[k] + " pads on deck " + letter(i)}
              data-hint={
                padNames[k] + (k === "loop" ? " · lengths in beats" : "")
              }
              onClick={() => issue("bank", { side: i, bank: k })}
            >
              <span>{padNames[k]}</span>
              <span>{compactNames[k]}</span>
            </button>
          ))}
        <label className="moreBanks">
          {complex && !sampler ? <span>{padNames[bank]}</span> : null}
          <Icon name={complex && !sampler ? "down" : "dots"} size={13} />
          <select
            aria-label={"Pad mode on deck " + letter(i)}
            value={bank}
            data-id={"pad-mode-" + i}
            disabled={locked}
            onChange={(e) =>
              issue("bank", { side: i, bank: e.target.value, page: 0 })
            }
          >
            {Object.entries(padNames).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="padPage"
          data-midi={"abcdefgh"[i] + ".pageflip"}
          data-id={"page-" + i}
          disabled={locked}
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
      <div className="bankKeys">
        {jumps.map((value, index) => {
          const n = index + page * 8;
          const jump = shifted ? -value : value;
          const hot = bank === "hot" ? hotCue(song, n) : undefined;
          const art = hot && (song?.mine?.styles?.[hot.key] ?? hot.art);
          const beats = 2 ** index / (page ? 16 : 1);
          const pitch = notes[n];
          const pad = index + (bank === "fx2" ? 8 : 0);
          const key = bank === "key" || bank === "keyboard";
          const assigned = (s.room?.group?.samples ?? s.samples)?.find(
            (x) => x.index === n,
          );
          const voice = assigned?.name ?? "+";
          const extraName = sampler
            ? assigned?.failed
              ? "Missing"
              : assigned && !assigned.ready
                ? "Loading"
                : voice
            : key
              ? pitch
                ? sign(pitch)
                : "Root"
              : padEffects[pad] + (page ? "×4" : "");
          const description = sampler
            ? assigned
              ? "Play " + voice + " · Shift to stop · Right-click to edit"
              : "Choose a sample for pad " + (n + 1)
            : key
              ? (bank === "keyboard" ? "Hold to play " : "Transpose to ") +
                (pitch ? sign(pitch) + " semitones" : "original key")
              : "Hold for " +
                (pad === 3 ? "Tremolo" : padEffects[pad]) +
                (page ? " · fast" : "");
          const selected = complex
            ? sampler
              ? !!((s.view.board.sampler?.mask ?? 0) & (1 << n))
              : bank === "keyboard"
                ? d.key_pad === n + 1
                : bank === "key"
                  ? (d.key_shift ?? 0) === pitch
                  : d.pad_fx ===
                    index + 1 + page * 8 + (bank === "fx2" ? 16 : 0)
            : bank === "loop" &&
              activeLoop &&
              Math.abs(
                d.loop_out - d.loop_in - (beats * 60 * HZ) / d.marks.bpm,
              ) < 0.5;
          const modified = shifted
            ? sampler
              ? ["× " + voice, "Stop " + voice]
              : bank === "key"
                ? ["Root", "Reset key shift"]
                : bank === "loop"
                  ? ["Exit", "Exit loop"]
                  : bank === "hot" && !hot
                    ? ["·", "No cue saved here"]
                    : null
            : null;
          const short = modified
            ? modified[0]
            : complex
              ? extraName
              : bank === "jump"
                ? sign(jump)
                : bank === "loop"
                  ? selected
                    ? "Exit"
                    : beats < 1
                      ? "1/" + 1 / beats
                      : beats
                  : hot
                    ? hot.name || clock(hot.at)
                    : "+";
          const hint = modified
            ? modified[1]
            : complex
              ? description
              : bank === "jump"
                ? "Jump " +
                  (jump < 0 ? "back " : "forward ") +
                  Math.abs(jump) +
                  (Math.abs(jump) === 1 ? " beat" : " beats")
                : bank === "loop"
                  ? selected
                    ? "Exit loop"
                    : "Loop " + beats + (beats === 1 ? " beat" : " beats")
                  : hot
                    ? "Go to " +
                      (hot.name || "cue") +
                      " · " +
                      clock(hot.at, true)
                    : "Set hot cue " + (n + 1) + " here";
          const press = (shift = false) => {
            if (
              (sampler || d.length) &&
              !locked &&
              !s.review &&
              !releases.current.has(index)
            ) {
              if (sampler && !assigned) {
                if (!shift && !shifted) open(n);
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
              disabled={locked || !!s.review || (!sampler && !d.length)}
              onContextMenu={
                sampler && !locked
                  ? (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      open(n);
                    }
                  : undefined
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
              style={
                art
                  ? ({ "--color": cueColors[art.ink] } as CSSProperties)
                  : undefined
              }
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
              {art && !modified && <Icon name={art.icon} size={13} />}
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
            .then(() => {
              close();
              complain("Beat jumps saved for all four decks");
            })
            .catch((e) => warn(String(e)));
        }}
      >
        <p>
          Set the number of beats on each pad. A minus sign moves back. A
          positive number moves forward. All four decks use this bank.
        </p>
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
