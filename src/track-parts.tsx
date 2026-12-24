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
  type Side,
  type Deck,
  type StemProgress,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import { stemFrames } from "./stem-wave";

const sources = [
  { bit: 1, name: "Drums", icon: "drums" },
  { bit: 2, name: "Vocal", icon: "vocal" },
  { bit: 4, name: "Instruments", icon: "song" },
] as const;
const studioSources = [
  sources[0],
  sources[1],
  { bit: 8, name: "Bass", icon: "bass" },
  { bit: 16, name: "Other", icon: "song" },
] as const;
function supportsBass(s: Snapshot) {
  const group = s.room?.group;
  return (
    !group ||
    (group.network.minor >= 15 &&
      group.people.every((p) => !p.connected || p.build.network.minor >= 15))
  );
}
function studioHere(d: Deck) {
  const page = Math.floor(d.pos / stemFrames);
  return !!d.detail && page >= d.detail.from && page < d.detail.until;
}
function activePart(mask: number, bit: number) {
  return !!((mask & 4 ? mask | 24 : mask) & bit);
}
export function partNames(mask: number) {
  return mask === 7
    ? "All parts"
    : mask === 0
      ? "None"
      : (mask > 7 ? studioSources : sources)
          .filter((p) => mask & p.bit)
          .map((p) => p.name)
          .join(" + ");
}

export function SendParts({ s }: { s: Snapshot }) {
  const b = s.view.board;
  const mask = b.beat_fx?.parts ?? 7;
  const buttons =
    mask > 7 || (supportsBass(s) && b.decks.some(studioHere))
      ? studioSources
      : sources;
  return (
    <div className="sendParts">
      <div>
        <span>Deck FX</span>
        <small>Shift + click to solo</small>
      </div>
      <div className="partStrip">
        {buttons.map(({ name, bit, icon }) => (
          <button
            key={bit}
            type="button"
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
            {bit === 4 ? "Inst" : name}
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
    <div
      className="stemRanges"
      role="img"
      aria-label={
        spans
          .map((r) => "Prepared locally " + range(r.from, r.until))
          .join(", ") || "No prepared sections yet"
      }
    >
      {compact &&
        p.vocals?.map(([a, b]) => (
          <span
            className="vocalSection"
            key={a}
            style={geometry(a / 12, b / 12)}
          />
        ))}
      {spans.map(({ from, until }) => (
        <i key={from} style={geometry(from, until)} />
      ))}
      {p?.active != null && <b style={geometry(p.active, p.active + 1)} />}
      {!compact && (
        <em style={{ left: Math.min(100, (100 * d.pos) / d.length) + "%" }} />
      )}
    </div>
  );
}

function Quality({ s, i }: { s: Snapshot; i: Side }) {
  const d = s.view.board.decks[i],
    state = s.stems?.decks[i];
  if (!d.length || s.review) return null;
  if (!on("stems"))
    return "__TAURI_INTERNALS__" in window ? null : (
      <small>Instant separation · Studio requires the desktop app.</small>
    );
  if (!s.stems) return <small>Studio unavailable. Using Instant.</small>;
  const shared = !!s.room && s.room.role !== "solo";
  const p = state?.id === d.id && state.rev === d.rev ? state : null;
  const spans = p?.ready ?? [];
  const done =
    spans.length === 1 &&
    spans[0].from === 0 &&
    spans[0].until * stemFrames >= d.length;
  const working = p?.preparing;
  const position = Math.floor(d.pos / stemFrames);
  const detail =
    d.detail && d.detail.from <= position && position < d.detail.until;
  const waitingForRoom =
    shared &&
    p?.enabled &&
    !detail &&
    spans.some(({ from, until }) => from <= position && position < until);
  const send = (action: string) =>
    issue("stems", { action, side: i, id: d.id, rev: d.rev });

  const range = (a: number, b: number) =>
    clock(a * stemFrames) + " – " + clock(Math.min(b * stemFrames, d.length));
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
              ? "Stem engine missing"
              : working
                ? "Preparing on this computer"
                : spans.length
                  ? "Finish this track"
                  : "Start at the playhead"}
          </small>
          {s.stems.available && (
            <button
              type="button"
              className={working ? "" : "prepareStems"}
              data-id={"stem-prepare-" + i}
              onClick={() => send(working ? "pause" : "prepare")}
            >
              {working ? "Pause" : spans.length ? "Resume" : "Prepare track"}
            </button>
          )}
        </div>
      )}
      {(shared || working || spans.length > 0) && (
        <>
          <StemCoverage d={d} p={p} />
          <small className="stemReady">
            <strong>{detail ? "Studio" : "Instant"} here</strong>
            {p?.waiting_audio
              ? "Waiting for audio"
              : p?.waiting
                ? "Waiting for free memory"
                : working && p?.active != null
                  ? "Preparing " + range(p.active, p.active + 1)
                  : done
                    ? shared
                      ? "Full track ready locally"
                      : "Full track ready"
                    : working
                      ? "Queued"
                      : ""}
          </small>
          {!done && spans.length > 0 && (
            <small>
              {shared ? "Ready locally" : "Ready"}{" "}
              {spans.map((r) => range(r.from, r.until)).join(", ")}
            </small>
          )}
          {waitingForRoom && (
            <small>Waiting for the room to match this section.</small>
          )}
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
  const studio = studioHere(d) && supportsBass(s);
  const buttons = studio || bits > 7 ? studioSources : sources;
  const solo = (bit: number) => act(i, d, "parts", bits === bit ? 7 : bit);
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
        className="quickParts"
        role="group"
        aria-label={"Deck " + letter(i) + " parts"}
      >
        {buttons.map(({ name, bit, icon }) => (
          <button
            type="button"
            disabled={blocked}
            key={bit}
            aria-label={name + " on deck " + letter(i)}
            data-midi={
              bit > 4
                ? undefined
                : "abcdefgh"[i] + "." + icon.replace("song", "inst")
            }
            data-id={"part-" + i + "-" + bit}
            data-hint={
              name +
              (bits === bit
                ? " · Shift + click to restore all"
                : " · Shift + click to solo")
            }
            data-stem={bit}
            aria-pressed={activePart(bits, bit)}
            onClick={(e) =>
              e.shiftKey ? solo(bit) : act(i, d, "toggle_part", bit)
            }
          >
            <Icon name={icon} size={16} />
            <span>{bit === 4 ? "Inst" : name}</span>
          </button>
        ))}
        {bits !== 7 && d.length > 0 && !direct && (
          <button
            type="button"
            className="restoreParts"
            data-id={"restore-parts-" + i}
            aria-label={"Restore all parts on deck " + letter(i)}
            data-hint="Restore all parts"
            disabled={blocked}
            onClick={() => act(i, d, "parts", 7)}
          >
            <Icon name="reset" size={15} />
          </button>
        )}
        <button
          className={
            "partKey gridEdit bare" +
            (bits !== 7 || d.part_eq || dual ? " lit" : "")
          }
          data-id={"parts-" + i}
          aria-label={
            (i < 4 && sides.includes(linked)
              ? "Track parts and dual control "
              : "Track parts ") + letter(i)
          }
          data-hint="Move a part or link decks"
          aria-description={title}
          popoverTarget={name}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            if (ref.current) {
              ref.current.style.left =
                Math.max(
                  8,
                  Math.min(
                    innerWidth - (buttons === studioSources ? 418 : 342),
                    r.right - 208,
                  ),
                ) + "px";
              ref.current.style.top =
                Math.max(8, Math.min(innerHeight - 465, r.bottom + 6)) + "px";
            }
          }}
        >
          {dual && <Icon name="link" size={13} />}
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
          {bits > 7 && !studio && (
            <small>
              Instant groups bass with Other. Separate bass returns in Studio
              sections.
            </small>
          )}
        </fieldset>
        <fieldset disabled={blocked}>
          <div className="partStrip" role="group" aria-label="Solo a part">
            {buttons.map(({ name, bit }) => (
              <button
                key={bit}
                type="button"
                data-id={"solo-part-" + i + "-" + bit}
                disabled={!d.length}
                aria-label={bits === bit ? "Restore all parts" : "Solo " + name}
                aria-pressed={bits === bit}
                data-hint={
                  bits === bit
                    ? "Restore all parts"
                    : "Play only " + name.toLowerCase()
                }
                onClick={() => solo(bit)}
              >
                {bits === bit
                  ? "Restore all"
                  : "Solo " + (bit === 4 ? "Inst" : name)}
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
            <span>
              {d.part_eq
                ? "High · Vocal   /   Mid · Inst   /   Low · Drums"
                : "Use EQ knobs as part levels"}
            </span>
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
              {buttons.map(({ name, bit }) => (
                <button
                  key={bit}
                  data-id={"move-" + i + "-" + bit}
                  disabled={!!noMove || !activePart(bits, bit)}
                  onClick={() => move(bit)}
                >
                  {bit === 4 ? "Inst" : name}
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
                        ? "Replaces the paused track on " +
                          otherLabel +
                          ". Its fader stays put."
                        : "Keeps the same timing and uses the destination fader."}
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
        <small>
          {direct
            ? "Switch back to a computer input to use parts."
            : dual
              ? "Transport, jogs, loops and jumps move together."
              : "Muted parts may still be faintly audible."}
        </small>
      </div>
    </>
  );
}
