import { useVisibleSides } from "./deck-count";
import { on } from "./flags";
import { useRef, useState } from "react";
import {
  act,
  blank,
  clock,
  cssSide,
  external,
  issue,
  letter,
  mayUse,
  roleName,
  type Side,
  type Deck,
  type StemProgress,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { stemFrames } from "./stem-wave";

import { BASS, parts, partNames } from "./mix-labels";
function studioHere(d: Deck) {
  const page = Math.floor(d.pos / stemFrames);
  return !!d.detail && page >= d.detail.from && page < d.detail.until;
}
function progress(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i],
    p = s.stems?.decks[i];
  return p?.id === d.id && p.rev === d.rev ? p : null;
}
/** Studio is ready here, and others in the room keep the deck on Instant. */
function studioWait(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i],
    p = progress(s, i),
    g = s.room?.group;
  const page = Math.floor(d.pos / stemFrames);
  if (!g || !p?.enabled || studioHere(d)) return;
  if (!p.ready.some((r) => r.from <= page && page < r.until)) return;
  // While sections still arrive, every one is ready here before the room
  // agrees on it. That is no wait, and neither is the agreement itself.
  const names = g.decks[i]?.studio_waiting?.map((who) => roleName(who, g));
  if (p.preparing || !names?.length) return;
  return "Waiting for " + names.join(", ");
}
/** Why Bass can't work at the playhead yet. */
function bassState(s: Snapshot, i: Side) {
  if (!s.stems?.available) return "Studio unavailable";
  const p = progress(s, i);
  const page = Math.floor(s.view.board.decks[i].pos / stemFrames);
  const ready = p?.ready.some((r) => r.from <= page && page < r.until);
  const wait = studioWait(s, i);
  if (wait) return wait;
  if (!ready && s.stems.paused && p?.preparing) return "Stem generation paused";
  return ready || p?.preparing ? "Preparing" : "Not prepared";
}
function activePart(mask: number, bit: number) {
  return !!((mask & 4 ? mask | 24 : mask) & bit);
}
export function SendParts({ s }: { s: Snapshot }) {
  const b = s.view.board;
  const mask = b.beat_fx?.parts ?? 7;
  const bass = b.decks.some(studioHere);
  return (
    <div className="sendParts">
      <div>
        <span>Deck FX</span>
        <small>Shift + click to solo</small>
      </div>
      <div className="partStrip">
        {parts(bass || mask > 7).map(({ name, short, bit, icon }) => (
          <button
            key={name}
            type="button"
            disabled={bit === BASS && !bass}
            data-id={"sendpart-" + bit}
            aria-pressed={activePart(mask, bit)}
            onClick={(e) =>
              act(
                0,
                b.decks[0],
                e.shiftKey ? "solo_fx_part" : "toggle_fx_part",
                bit,
              )
            }
          >
            <Icon name={icon} size={14} />
            {short}
          </button>
        ))}
      </div>
    </div>
  );
}

export function StemCoverage({
  d,
  p,
  compact = false,
}: {
  d: Deck;
  p?: StemProgress | null;
  compact?: boolean;
}) {
  if (
    !p ||
    !d.length ||
    d.id !== p.id ||
    d.rev !== p.rev ||
    (!p.ready.length && !p.preparing)
  )
    return null;
  const spans = p.ready;
  const geometry = (from: number, until: number) => ({
    left: (100 * from * stemFrames) / d.length + "%",
    width:
      (100 * (Math.min(d.length, until * stemFrames) - from * stemFrames)) /
        d.length +
      "%",
  });
  const range = (a: number, b: number) =>
    clock(a * stemFrames) + " – " + clock(Math.min(b * stemFrames, d.length));
  return (
    <>
      {compact && !!p.vocals?.length && (
        <div
          className="vocalRanges"
          role="img"
          aria-label={
            "Vocals · " +
            p.vocals.map(([a, b]) => range(a / 12, b / 12)).join(", ")
          }
        >
          {p.vocals.map(([a, b]) => (
            <span
              className="vocalSection"
              key={a}
              style={geometry(a / 12, b / 12)}
            />
          ))}
        </div>
      )}
      <div
        className="stemRanges"
        role="img"
        aria-label={
          spans
            .map((r) => "Prepared locally " + range(r.from, r.until))
            .join(", ") || "No prepared sections yet"
        }
      >
        {spans.map(({ from, until }) => (
          <i key={from} style={geometry(from, until)} />
        ))}
        {p.active?.map((page) => (
          <b key={page} style={geometry(page, page + 1)} />
        ))}
        {!compact && (
          <em style={{ left: Math.min(100, (100 * d.pos) / d.length) + "%" }} />
        )}
      </div>
    </>
  );
}

function preparationStatus(
  p: StemProgress | null,
  paused: boolean,
  done: boolean,
  sections: string,
) {
  if (paused && p?.preparing)
    return p.active?.length ? "Finishing current section" : "Queued";
  if (p?.waiting_audio) return "Waiting for audio";
  if (p?.waiting) return "Waiting for free memory";
  if (done) return "Ready";
  if (!p?.preparing) return "";
  return p.paused ? "Paused · sound load high" : sections;
}

function Quality({ s, i }: { s: Snapshot; i: Side }) {
  const d = s.view.board.decks[i];
  if (!d.length || s.review) return null;
  if (!on("stems")) return null;
  if (!s.stems) return <small>Studio unavailable</small>;
  const shared = !!s.room && s.room.role !== "solo";
  const p = progress(s, i);
  const spans = p?.ready ?? [];
  const done =
    spans.length === 1 &&
    spans[0].from === 0 &&
    spans[0].until * stemFrames >= d.length;
  const working = p?.preparing;
  const paused = !!s.stems.paused;
  const action = paused
    ? working
      ? "Remove from queue"
      : "Queue track"
    : working
      ? "Pause"
      : spans.length
        ? "Resume"
        : "Prepare track";
  const position = Math.floor(d.pos / stemFrames);
  const detail =
    d.detail && d.detail.from <= position && position < d.detail.until;
  const wait = studioWait(s, i);
  const send = (action: string) =>
    issue("stems", { action, side: i, id: d.id, rev: d.rev });

  const range = (a: number, b: number) =>
    clock(a * stemFrames) + " – " + clock(Math.min(b * stemFrames, d.length));
  const sections =
    spans.reduce((n, r) => n + r.until - r.from, 0) +
    " / " +
    Math.ceil(d.length / stemFrames);
  return (
    <section
      className="stemQuality"
      data-id={"stem-quality-" + i}
      aria-label="Stem quality"
    >
      {(!done || p?.error) && (
        <div>
          <small>
            {!s.stems.available
              ? "Selecta is missing files"
              : paused
                ? "Stem generation paused"
                : working
                  ? "Preparing"
                  : ""}
          </small>
          {s.stems.available && (
            <button
              type="button"
              className={working ? "" : "prepareStems"}
              data-id={"stem-prepare-" + i}
              onClick={() => send(working ? "pause" : "prepare")}
            >
              {action}
            </button>
          )}
        </div>
      )}
      {(shared || working || spans.length > 0) && (
        <>
          <StemCoverage d={d} p={p} />
          <small>The bar above the waveform shows likely vocals.</small>
          <small className="stemReady">
            <strong>{detail ? "Studio" : "Instant"} here</strong>
            {preparationStatus(p, paused, done, sections)}
          </small>
          {!done && spans.length > 0 && (
            <small>
              Ready {spans.map((r) => range(r.from, r.until)).join(", ")}
            </small>
          )}
          {wait && <small className="studioWait">{wait}</small>}
        </>
      )}
      {p?.error && <small className="bad">{p.error}</small>}
    </section>
  );
}
export function TrackParts({
  s,
  i,
  readOnly,
}: {
  s: Snapshot;
  i: Side;
  readOnly: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const b = s.view.board;
  const d = b.decks[i];
  const linked = (i ^ 2) as Side;
  const sides = useVisibleSides();
  const [selected, setTarget] = useState<Side>(linked);
  const j = sides.includes(selected) ? selected : ((i ^ 1) as Side);
  const other = b.decks[j];
  const pair = b.decks[linked];
  const dual = i < 4 && s.pads.dual[i & 1];
  const bits = d.parts ?? 7;
  const studio = studioHere(d);
  const buttons = parts(studio || bits > 7);
  const wait = studioWait(s, i);
  const solo = (bit: number) => act(i, d, "parts", bits === bit ? 7 : bit);
  const toggle = (bit: number, shift: boolean) =>
    shift ? solo(bit) : act(i, d, "toggle_part", bit);
  const direct = external(s.audio, i);
  const blocked = readOnly || direct;
  const busy = other.playing || other.jog?.touch || other.jog?.reverse;
  const owned = other.owner && !mayUse(other, s);
  const leader = b.decks.some((x, k) => k !== j && x.sync && x.leader === j);
  const noMove =
    busy ||
    leader ||
    owned ||
    external(s.audio, j) ||
    (!other.length && other.id !== blank);
  const name = "partsDeck" + i;
  const title =
    "Deck " +
    letter(i) +
    " · " +
    partNames(bits) +
    (d.part_eq ? " · Part EQ" : "") +
    (dual ? " · Dual control" : "");
  const otherLabel = "Deck " + letter(j);
  const move = (bit: number) =>
    issue("control", {
      change: {
        op: "split",
        side: i,
        id: d.id,
        rev: d.rev,
        value: bit,
        destination: j,
        partner: { id: other.id, rev: other.rev },
      },
    });
  return (
    <>
      <div
        data-pointer-group="stems"
        className="quickParts"
        role="group"
        aria-label={"Deck " + letter(i) + " parts"}
      >
        {buttons.map(({ name, bit, icon }) => (
          <button
            type="button"
            disabled={blocked || (bit === BASS && !studio)}
            key={name}
            aria-label={name + " on deck " + letter(i)}
            aria-description={
              bit === BASS && !studio && d.length ? bassState(s, i) : undefined
            }
            data-midi={
              bit === BASS
                ? undefined
                : "abcdefgh"[i] + "." + icon.replace("song", "inst")
            }
            data-id={"part-" + i + "-" + bit}
            data-hint={
              bit === BASS && !studio
                ? name
                : name +
                  (bits === bit
                    ? " · Shift + click to restore all"
                    : " · Shift + click to solo")
            }
            data-stem={bit}
            aria-pressed={activePart(bits, bit)}
            onClick={(e) => toggle(bit, e.shiftKey)}
          >
            <Icon name={icon} size={16} />
          </button>
        ))}
        <button
          type="button"
          className="restoreParts"
          data-id={"restore-parts-" + i}
          aria-label={"Restore all parts on deck " + letter(i)}
          data-hint="Restore all parts"
          disabled={blocked || bits === 7 || !d.length}
          onClick={() => act(i, d, "parts", 7)}
        >
          <Icon name="reset" size={15} />
        </button>
        <button
          className={
            "partKey gridEdit bare" +
            (bits !== 7 || d.part_eq || dual ? " lit" : "") +
            (wait ? " studioWaiting" : "")
          }
          data-id={"parts-" + i}
          aria-label={
            (i < 4 && sides.includes(linked)
              ? "Track parts and dual control "
              : "Track parts ") + letter(i)
          }
          data-hint={wait ? "Instant stems · " + wait : "Track parts"}
          aria-description={title + (wait ? " · Instant · " + wait : "")}
          popoverTarget={name}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            if (ref.current) {
              ref.current.style.left =
                Math.max(8, Math.min(innerWidth - 418, r.right - 208)) + "px";
              // Below the title bar, so the window buttons stay free.
              ref.current.style.top = `max(var(--bar) + 4px, min(100vh - 465px, ${r.bottom + 6}px))`;
            }
          }}
        >
          {dual && <Icon name="link" size={13} />}
          {!dual && (
            <span className="partSymbol">
              <Icon name="drums" size={14} />
            </span>
          )}
          <Icon name="down" size={13} />
        </button>
      </div>
      <div
        className="beatTools partTools"
        id={name}
        ref={ref}
        popover="auto"
        role="group"
        aria-label={"Track parts " + letter(i)}
      >
        <div className="beatHead">
          <strong>Deck {letter(i)} · Track parts</strong>
          <button
            className="bare"
            aria-label="Close track parts"
            popoverTarget={name}
            popoverTargetAction="hide"
          >
            <Icon name="close" />
          </button>
        </div>
        {/* Every desktop prepares its own copy, even on another DJ's deck. */}
        <fieldset disabled={direct || !!s.checking?.[i]}>
          <Quality i={i} s={s} />
          {bits > 7 && !studio && <small>Bass is in Inst here</small>}
        </fieldset>
        <fieldset disabled={blocked}>
          <div
            className="partStrip partSwitches"
            role="group"
            aria-label="Track parts"
          >
            {buttons.map(({ name, short, bit }) => (
              <button
                key={name}
                type="button"
                disabled={bit === BASS && !studio}
                aria-label={name + " on deck " + letter(i)}
                aria-pressed={activePart(bits, bit)}
                onClick={(e) => toggle(bit, e.shiftKey)}
              >
                {short}
              </button>
            ))}
            <button
              type="button"
              disabled={bits === 7 || !d.length}
              onClick={() => act(i, d, "parts", 7)}
            >
              Restore
            </button>
          </div>
          <div className="partStrip" role="group" aria-label="Solo a part">
            {buttons.map(({ name, short, bit }) => (
              <button
                key={name}
                type="button"
                data-id={"solo-part-" + i + "-" + bit}
                disabled={
                  !d.length || (bit === BASS && !studio && bits !== bit)
                }
                aria-label={bits === bit ? "Restore all parts" : "Solo " + name}
                aria-pressed={bits === bit}
                data-hint={
                  bits === bit
                    ? "Restore all parts"
                    : "Play only " + name.toLowerCase()
                }
                onClick={() => solo(bit)}
              >
                {bits === bit ? "Restore all" : "Solo " + short}
              </button>
            ))}
          </div>
          <div className="partEqRow">
            <button
              data-id={"part-eq-" + i}
              aria-pressed={!!d.part_eq}
              onClick={() => act(i, d, "toggle_part_eq")}
            >
              <Icon name="settings" size={15} />
              Part EQ
            </button>
            {d.part_eq && <span>High · Vocal / Mid · Inst / Low · Drums</span>}
          </div>
          <div className="partRoute">
            <div className="partDestination">
              <span>Move a part to</span>
              <div
                className="partDecks"
                role="radiogroup"
                aria-label="Destination deck"
                data-id={"move-target-" + i}
              >
                {sides
                  .filter((k) => k !== i)
                  .map((k) => (
                    <label className={cssSide(k)} key={k}>
                      <input
                        type="radio"
                        name={"move-target-" + i}
                        value={k}
                        checked={j === k}
                        aria-label={"Deck " + letter(k)}
                        onChange={() => setTarget(k)}
                      />
                      <span>{letter(k)}</span>
                    </label>
                  ))}
              </div>
            </div>
            <div className="partStrip movePart">
              {buttons.map(({ name, short, bit }) => (
                <button
                  key={name}
                  data-id={"move-" + i + "-" + bit}
                  disabled={
                    !!noMove ||
                    !activePart(bits, bit) ||
                    (bit === BASS && !studio)
                  }
                  onClick={() => move(bit)}
                >
                  {short}
                  <Icon name="arrow" size={13} />
                </button>
              ))}
            </div>
            <small>
              {busy
                ? otherLabel + " is playing. Pause it first."
                : owned
                  ? "A friend owns " + otherLabel + "."
                  : leader
                    ? otherLabel +
                      " sets the tempo. Release its followers first."
                    : noMove
                      ? "Check the input and track on " + otherLabel + "."
                      : other.length
                        ? "Replaces the track on " + otherLabel + "."
                        : ""}
            </small>
          </div>
        </fieldset>
        {i < 4 && sides.includes(linked) && (
          <button
            className="dualKey"
            data-id={"dual-" + i}
            aria-pressed={dual}
            disabled={
              !!s.review ||
              (!dual &&
                (blocked ||
                  (!!pair.owner && !mayUse(pair, s)) ||
                  !pair.length ||
                  external(s.audio, linked)))
            }
            onClick={() => issue("dual", { side: i })}
          >
            <Icon name="link" size={15} />
            Dual control · {(i & 1) + 1} + {(i & 1) + 3}
            <strong>{dual ? "On" : "Off"}</strong>
          </button>
        )}
        {direct && <small>Switch back to a computer input to use parts.</small>}
      </div>
    </>
  );
}
