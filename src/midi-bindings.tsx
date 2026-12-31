import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Empty } from "./empty";
import { Icon } from "./icons";
import {
  bindingName,
  targets,
  modeOf,
  padTarget,
  sameSlot,
} from "./midi-targets";
import { similar } from "./setting-language";
export { zoneName } from "./midi-targets";

export type Input = {
  port: string;
  status: number;
  number: number;
  reverse?: boolean;
};
type Detection = {
  key: Input;
  target?: string;
  fine: boolean;
  value: number;
  conflict: string | null;
  factory: boolean;
};
export type Selection = {
  ticket: number;
  target: string;
  listening: boolean;
  source: string;
  candidate: Detection | null;
  notice: string;
};
export type MapStatus = {
  selected?: number[];
  layout?: { left: number[]; right: number[] };
  session: Selection | null;
  ports: { id: string; label: string }[];
  bindings: Record<string, Input>;
  factory: Record<string, [number, number]>;
  flx: string[];
};

export function wire(k: Input) {
  const ch = "Ch " + ((k.status & 15) + 1) + " · ";
  if (k.status >= 224) return ch + "Pitch bend";
  return ch + (k.status >= 176 ? "CC " : "Note ") + k.number;
}
const linked = (a: string) =>
  a.includes(".padhold")
    ? a.replace(".padhold", ".pad")
    : a.replace(".pad", ".padhold");
export const custom = (status: MapStatus, target: string) =>
  status.bindings[target] ?? status.bindings[linked(target)];
export function currentInput(status: MapStatus, target: string) {
  const [zone, action] = target.split(".");
  const selected = status.selected?.[zone === "left" ? 0 : 1];
  const fixed =
    (zone === "left" || zone === "right") && selected != null
      ? "abcdefgh"[selected] + "." + action
      : target;
  if (
    padTarget(fixed) &&
    !fixed.includes("@") &&
    (status.factory[fixed + "@0:0"] || status.factory[linked(fixed) + "@0:0"])
  )
    return;
  return native(status, fixed);
}

const midiAddress = ({ status, number }: Input) => status + ":" + number;
function occupied(status: MapStatus) {
  const taken = new Set<string>();
  const port = status.flx[0];
  if (port != null)
    for (const mapping of Object.values(status.bindings))
      if (mapping.port === port) taken.add(midiAddress(mapping));
  return taken;
}
export function native(
  status: MapStatus,
  target: string,
  taken?: ReadonlySet<string>,
) {
  if (target.startsWith("left.") || target.startsWith("right.")) return;
  const pair = status.factory[target] ?? status.factory[linked(target)];
  if (!pair || !status.flx.length) return;
  const input = { port: status.flx[0], status: pair[0], number: pair[1] };

  if ((taken ?? occupied(status)).has(midiAddress(input))) return;
  return input;
}
export const device = (status: MapStatus, key: Input) =>
  status.ports.find((d) => d.id === key.port)?.label ?? "Disconnected";
export function Address({
  status,
  input,
  label,
  fine,
}: {
  status: MapStatus;
  input?: Input;
  label: string;
  fine?: boolean;
}) {
  return (
    <div className="inputBlock">
      <small>{label}</small>
      {input ? (
        <>
          <strong data-hint-clip>{device(status, input)}</strong>
          <span>
            {wire(input)}
            {fine && " · 14-bit"}
            {input.reverse && " · Reversed"}
          </span>
        </>
      ) : (
        <strong className="unbound">Unassigned</strong>
      )}
    </div>
  );
}

// The two platters follow Deck Select. Mixer strips have independent controls.
const strip = new Set([
  "trim",
  "high",
  "mid",
  "low",
  "color",
  "fader",
  "cue",
  "routeleft",
  "routethru",
  "routeright",
  "load",
]);
export function sideTarget(status: MapStatus, physical: string) {
  const [channel, action] = physical.split(".");
  if (!/^[a-h]$/.test(channel) || strip.has(action)) return;
  const deck = "abcdefgh".indexOf(channel) + 1;
  const l = status.layout?.left.includes(deck);
  const r = status.layout?.right.includes(deck);
  if (l === r) return;
  return (l ? "left." : "right.") + action;
}

export function learnTarget(status: MapStatus, physical: string) {
  if (custom(status, physical)) return physical;
  return sideTarget(status, physical) ?? physical;
}

export function followingDecks(status: MapStatus, key: string) {
  const [hand, action] = key.split(".");
  if (hand !== "left" && hand !== "right") return [];
  return (status.layout?.[hand] ?? []).filter(
    (n) => learnTarget(status, "abcdefgh"[n - 1] + "." + action) === key,
  );
}
const switches = ["mix.nextleft", "mix.nextright"];
const isDirect = (k: string) => /^mix\.select(left|right)[1-8]$/.test(k);
const selectors = [...switches, ...targets.filter(isDirect)];
const ordered = targets.filter((k) => !switches.includes(k) && !isDirect(k));
function matchesBinding(terms: string[], k: string, label: string) {
  const text = (
    label +
    " " +
    k +
    (switches.includes(k) || isDirect(k)
      ? " switch swap cycle select layer change decks button"
      : "")
  ).toLowerCase();
  const words = text.split(/[^a-z0-9]+/);
  return terms.every(
    (t) => text.includes(t) || words.some((w) => similar(t, w)),
  );
}
function hiddenPad(status: MapStatus, k: string, assigned: boolean) {
  if (!k.includes(".pad")) return false;
  if (modeOf(k) === "button" && !status.bindings[k] && assigned) return true;
  return k.includes(".padhold") && !!status.bindings[linked(k)];
}

function scopedBindings(
  status: MapStatus,
  kind: string,
  needle: string,
  selected?: string,
) {
  const scoped = new Set(
    Object.keys(status.bindings).filter((k) => k.includes("@")),
  );
  if (kind === "factory" || needle || (selected && padTarget(selected))) {
    for (const k of Object.keys(status.factory)) {
      if (!k.includes("@")) continue;
      const fixed = k.replace(/\.pad(?=\d)/, ".padhold");
      if (
        !needle &&
        kind !== "factory" &&
        selected &&
        !sameSlot(fixed, selected) &&
        !sameSlot(sideTarget(status, fixed) || "", selected)
      )
        continue;
      if (!status.bindings[linked(fixed)]) scoped.add(fixed);
    }
  }

  return scoped;
}

function listed(kind: string, k: string, binding?: Input, factory?: Input) {
  if (kind === "factory") return !!factory && !binding;
  if (kind === "mine") return !!binding;
  if (kind === "assigned")
    return !!(binding || factory || isDirect(k) || switches.includes(k));
  return true;
}

function hiddenTarget(
  status: MapStatus,
  k: string,
  binding?: Input,
  factory?: Input,
) {
  if (hiddenPad(status, k, !!(binding || factory))) return true;
  if (binding) return false;
  if (isDirect(k)) {
    const hand = k.startsWith("mix.selectleft") ? "left" : "right";
    return !status.layout?.[hand].includes(Number(k.slice(-1)));
  }
  if (!factory || !padTarget(k) || k.includes("@")) return false;
  return !!(status.factory[k + "@0:0"] || status.factory[linked(k) + "@0:0"]);
}

function matchingBindings(
  status: MapStatus,
  kind: string,
  needle: string,
  selected?: string,
) {
  const scoped = scopedBindings(status, kind, needle, selected);
  const taken = occupied(status);
  const terms = needle.split(/\s+/);
  const show = kind === "assigned" && needle ? "all" : kind;
  return [...selectors, ...scoped, ...ordered].flatMap((k) => {
    const binding = custom(status, k),
      factory = native(status, k, taken);
    const entry = binding || factory;

    if (
      !listed(show, k, binding, factory) ||
      hiddenTarget(status, k, binding, factory)
    )
      return [];
    const label = bindingName(k);
    const origin = binding ? "Custom" : factory ? "Built-in" : "Unassigned";
    const label2 = entry ? device(status, entry) + " · " + wire(entry) : "";
    if (
      needle &&
      !matchesBinding(terms, k, label + " " + label2 + " " + origin)
    )
      return [];
    return [{ k, label, entry, label2, origin, binding }];
  });
}

export function Bindings({
  status,
  select,
}: {
  status: MapStatus;
  select: (key: string) => void;
}) {
  const [search, set] = useState("");
  const [kind, filter] = useState("assigned");
  const selected = status.session?.candidate?.target ?? status.session?.target;
  const needle = search.toLowerCase().trim();

  // Hovering the desk updates the hint but leaves the search results unchanged.
  const choose = useRef(select);
  useLayoutEffect(() => {
    choose.current = select;
  }, [select]);
  const rows = useMemo(
    () =>
      matchingBindings(status, kind, needle, selected).map(
        ({ k, label, entry, label2, origin, binding }) => (
          <button
            key={k}
            className="bare bindRow"
            data-id={"binding-" + k}
            aria-pressed={selected === k}
            onClick={() => choose.current(k)}
          >
            <span data-hint-clip>{label}</span>
            <span data-hint-clip>{entry ? label2 : ""}</span>
            <small className={binding ? "custom" : ""}>{origin}</small>
            <Icon name="arrow" size={14} />
          </button>
        ),
      ),
    [status, kind, needle, selected],
  );
  return (
    <section className="bindList" aria-label="Browse bindings">
      <div className="bindTools">
        <strong>Bindings</strong>
        <div className="findBinding">
          <Icon name="search" size={14} />
          <input
            type="search"
            data-id="find-binding"
            aria-label="Find a binding"
            placeholder="Control or MIDI input"
            value={search}
            onChange={(e) => set(e.target.value)}
          />
        </div>
        <select
          data-id="binding-filter"
          value={kind}
          aria-label="Show bindings"
          onChange={(e) => filter(e.target.value)}
        >
          <option value="assigned">
            {needle ? "All matches" : "Quick access"}
          </option>
          <option value="mine">Custom</option>
          <option value="factory">Built-in</option>
          <option value="all">All controls</option>
        </select>
      </div>
      <div className="bindRows" key={kind + needle}>
        {rows}
        {!rows.length && (
          <Empty
            icon={needle ? "search" : "midi"}
            name={needle ? "No matches" : "No bindings"}
          >
            <button
              onClick={() => {
                filter("all");
                set("");
              }}
            >
              All controls
            </button>
          </Empty>
        )}
      </div>
    </section>
  );
}
