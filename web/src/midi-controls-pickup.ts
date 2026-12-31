import type { Snapshot, PickupPreferences } from "../../src/api";
import {
  inputValue,
  validCurve,
  type ControlCurves,
} from "../../src/input-curves.ts";
import type { Gesture } from "./midi-controls-actions.ts";
import { heardByRoom } from "../../src/pickup-rules.ts";
import { withDjs } from "../../src/room-control.ts";
import { midiDecks } from "../../src/midi-models.ts";

const deckNames = ["trim", "low", "mid", "high", "color", "fader", "pitch"];
const mixNames = ["cross", "master", "beatdepth", "phones", "blend"];
export function midiTargets(
  model?: string,
  slots: readonly number[] = [0, 1, 2, 3],
  sampler = false,
) {
  const channels = midiDecks(model);
  if (!channels) return [];
  const strips =
    model === "FLX2" ? deckNames.filter((name) => name !== "trim") : deckNames;
  const master = model === "FLX2" ? ["cross", "master", "phones"] : mixNames;
  const samplerStrip = model === "FLX6" && sampler;
  const decks = [...new Set(slots.slice(0, channels))].flatMap((side) => {
    const names = samplerStrip && side === slots[3] ? ["pitch"] : strips;
    return names.map((name) => "abcdefgh"[side] + "." + name);
  });
  return decks.concat(
    master.map((name) => "mix." + name),
    samplerStrip || model === "FLX10" ? ["mix.samplelevel"] : [],
  );
}
const continuous = new Set([
  ...midiTargets("FLX10"),
  ...Array.from("efgh").flatMap((side) =>
    deckNames.map((name) => side + "." + name),
  ),
]);
const near = (a: number, b: number) =>
  Math.abs(a - b) <= 1 / 127 + Number.EPSILON;
// How long the board may still show a value the control has left: a room's
// send interval, round trip and playout. A refused move shows after this.
const lag = 600;
// Moves stay on their way while the room is out of reach, so their time
// stands still.
const reachable = (s: Snapshot, now: number) =>
  now - (s.room?.group?.stalled_ms ?? 0);
type Position = {
  value: number;
  target: number;
  waiting: boolean;
  // Values the board can still show while accepted moves are on their way,
  // each with the time the control moved past it.
  pending: { at: number; value: number }[];
};
const tracks = (p: Position, live: number, now: number) =>
  near(p.value, live) ||
  p.pending.some((x) => now - x.at < lag && near(x.value, live));
/** The shown board is behind this control's own moves, not against them. */
function moving(p: Position, live: number, now: number) {
  // Values the board has passed are over. A later return to one is somebody
  // else's move.
  const passed = p.pending.findIndex((x) => near(x.value, live));
  if (passed >= 0) p.pending.splice(0, passed);
  else if (near(p.value, live)) p.pending = [];
  return !p.waiting && !!p.pending.length && tracks(p, live, now);
}
const chosen = (p: PickupPreferences, target: string) =>
  (p.overrides[target] ?? p.mode) === "catch";
function software(
  s: Snapshot,
  target: string,
  board: Snapshot["view"]["board"],
) {
  const [side, name] = target.split(".");
  const deck = board.decks["abcdefgh".indexOf(side)];
  switch (name) {
    case "trim":
    case "low":
    case "mid":
    case "high":
      return deck?.[name] / 2;
    case "color":
      return (deck?.color + 1) / 2;
    case "fader":
      return deck?.fader;
    case "pitch":
      return (deck?.pitch / deck?.range + 1) / 2;
    default:
      return mixerPosition(s, board, name);
  }
}

function mixerPosition(
  s: Snapshot,
  board: Snapshot["view"]["board"],
  name: string,
) {
  switch (name) {
    case "cross":
      return (board.cross + 1) / 2;
    case "master":
      return board.master / 1.5;
    case "samplelevel":
      return board.sampler?.level;
    case "beatdepth":
      return board.beat_fx?.depth;
    case "phones":
      return s.view.phones.level;
    case "blend":
      return s.view.phones.blend;
  }
}
/** Where on its fader the tempo is that a deck kept after Sync. The engine
 * picks it up from the fader's resting place. A control left anywhere else
 * must come past that place or past the tempo. */
function heldTempo(s: Snapshot, target: string) {
  const [side, name] = target.split(".");
  const d = (s.plan ?? s.view.board).decks["abcdefgh".indexOf(side)];
  if (name !== "pitch") return;
  // On the way back to its own tempo the deck waits at zero already.
  if (d?.returning) return 0.5;
  if (d?.held_bpm != null)
    return (((d.held_bpm / d.marks.bpm - 1) * 100) / d.range + 1) / 2;
}

export function pickupPreferences(
  input?: Partial<PickupPreferences>,
): PickupPreferences {
  const mode = input?.mode === "catch" ? "catch" : "instant";
  const overrides: PickupPreferences["overrides"] = {};
  for (const [key, value] of Object.entries(input?.overrides ?? {}))
    if (continuous.has(key) && (value === "catch" || value === "instant"))
      overrides[key] = value;
  const curves: ControlCurves = {};
  for (const [key, points] of Object.entries(input?.curves ?? {}))
    if (continuous.has(key) && validCurve(key, points))
      curves[key] = [...points];
  return Object.keys(curves).length
    ? { mode, overrides, curves }
    : { mode, overrides };
}

function crossedTarget(
  prior: Position | undefined,
  live: number,
  value: number,
  held: number | undefined,
) {
  if (!prior) return false;
  // Only the physical control can cross the target. A mouse edit or a
  // room update invalidates the old crossing direction.
  const passed = (at: number) => (prior.value - at) * (value - at) <= 0;
  const crossed =
    Math.abs(live - prior.target) < 1e-6 &&
    (near(prior.value, live) || passed(live));
  return crossed || (held !== undefined && passed(held));
}

function pendingMoves(
  prior: Position | undefined,
  live: number,
  now: number,
  take: boolean,
  acquired: boolean,
) {
  const pending = take
    ? (prior?.pending ?? []).filter((p) => now - p.at < lag)
    : [];
  // The board's own value counts only where a move starts away from it.
  // Later ones it did not get from here are somebody else's.
  if (take)
    pending.push({
      at: now,
      value: prior && (acquired || pending.length) ? prior.value : live,
    });
  return pending;
}

type FaderMove = {
  op?: string;
  side: number;
  value?: number;
  mute_on_load?: boolean;
};

function mutesFader(change: FaderMove) {
  if (change.op === "fader") return change.value === 0;
  return (
    (change.op === "align_point" || change.op === "select") &&
    change.mute_on_load === true
  );
}
export class Pickup {
  private pickup = pickupPreferences();
  private positions = new Map<string, Position>();
  private reassigned = new Set<string>();
  private muted = new Set<string>();
  // Decks that just went back to their own tempo. The board can still show
  // the old place for a moment.
  private returned = new Map<string, number>();
  softwareMove(change: unknown, pickup: boolean, at = performance.now()) {
    const c = change as FaderMove | undefined;
    if (!c || !Number.isInteger(c.side) || c.side < 0 || c.side >= 8) return;
    if (c.op === "reset_pitch" || c.op === "tempo_lock") {
      const pitch = "abcdefgh"[c.side] + ".pitch",
        prior = this.positions.get(pitch);
      if (prior) Object.assign(prior, { waiting: true, pending: [] });
      this.returned.set(pitch, at);
      return;
    }
    const key = "abcdefgh"[c.side] + ".fader";
    if (pickup && mutesFader(c)) {
      const prior = this.positions.get(key);
      if (prior && near(prior.value, 0)) {
        this.muted.delete(key);
        return;
      }
      this.muted.add(key);
      if (prior) {
        prior.waiting = true;
        prior.pending = [];
      }
    } else if (c.op === "fader" || c.op === "unload" || c.op === "select") {
      this.muted.delete(key);
    }
  }
  samplerChanged(side: number) {
    this.positions.delete("mix.samplelevel");
    for (const name of deckNames)
      if (name !== "pitch")
        this.positions.delete("abcdefgh"[side] + "." + name);
  }
  reassign(mask: number) {
    for (let side = 0; side < 8; side++)
      if (mask & (1 << side)) {
        for (const name of deckNames) {
          const key = "abcdefgh"[side] + "." + name;
          this.positions.delete(key);
          this.muted.delete(key);
          this.reassigned.add(key);
        }
      }
  }
  shapeInput(g: Gesture): Gesture {
    const curve = this.pickup.curves?.[g.target];
    return curve
      ? {
          ...g,
          value: inputValue(g.target, g.value, g.fine, curve),
          fine: true,
        }
      : g;
  }
  configure(input: PickupPreferences, snapshot?: Snapshot) {
    const last = this.pickup;
    this.pickup = pickupPreferences(input);
    for (const [target, position] of this.positions) {
      if (
        last.curves?.[target]?.join() !== this.pickup.curves?.[target]?.join()
      ) {
        this.positions.delete(target);
        this.reassigned.add(target);
        continue;
      }
      if (chosen(last, target) === chosen(this.pickup, target)) continue;
      // The room's rule holds whatever the setting says.
      if (withDjs(snapshot?.room) && heardByRoom(target)) continue;
      position.pending = [];
      position.waiting = true;
    }
  }
  private catches(s: Snapshot, target: string) {
    return (
      this.reassigned.has(target) ||
      this.muted.has(target) ||
      heldTempo(s, target) !== undefined ||
      chosen(this.pickup, target) ||
      (heardByRoom(target) && withDjs(s.room))
    );
  }
  // Matches Pickup::take in src-tauri/src/midi/pickup.rs.
  moved(s: Snapshot, target: string, value: number, at: number) {
    if (!continuous.has(target)) return true;
    if (!Number.isFinite(value) || value < 0 || value > 1) return false;
    const now = reachable(s, at);
    const back = at - (this.returned.get(target) ?? -Infinity) < lag;
    if (!back) this.returned.delete(target);
    const live = back
      ? 0.5
      : (software(s, target, s.plan ?? s.view.board) ?? NaN);
    const held = back ? 0.5 : heldTempo(s, target);
    if (this.muted.has(target)) {
      const waiting = !near(value, 0);
      if (!waiting) {
        this.muted.delete(target);
        this.reassigned.delete(target);
      }
      this.positions.set(target, {
        value,
        target: value,
        waiting,
        pending: [],
      });
      return !waiting;
    }
    const prior = this.positions.get(target);
    const acquired = !!prior && !prior.waiting && tracks(prior, live, now);
    const take =
      (!back && !this.catches(s, target)) ||
      acquired ||
      near(value, live) ||
      crossedTarget(prior, live, value, held);
    const pending = pendingMoves(prior, live, now, take, acquired);
    if (take) {
      this.reassigned.delete(target);
      this.returned.delete(target);
    }
    this.positions.set(target, {
      value,
      target: live,
      waiting: !take,
      pending,
    });
    return take;
  }
  telemetry(s: Snapshot, at = performance.now()) {
    const now = reachable(s, at);
    s.midi_positions = {};
    for (const [target, p] of this.positions) {
      // What the screen shows, which can trail the plan the moves go to.
      const live = software(s, target, s.view.board) ?? NaN;
      const catchUp = this.catches(s, target);
      const waiting = catchUp && (p.waiting || !tracks(p, live, now));
      s.midi_positions[target] = {
        value: p.value,
        pickup: this.muted.has(target) ? "zero" : catchUp ? "catch" : "instant",
        waiting,
        moving: !waiting && moving(p, live, now),
      };
    }
  }

  release(side?: number) {
    if (side === undefined) this.muted.clear();
    else this.muted.delete("abcdefgh"[side] + ".fader");
    if (side === undefined) this.reassigned.clear();
    for (const key of this.positions.keys())
      if (side === undefined || key.startsWith("abcdefgh"[side] + "."))
        this.positions.delete(key);
  }
}
