import { useState } from "react";
import { Icon } from "./icons";
import { bindingName, targets, modeOf } from "./midi-targets";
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
export function native(status: MapStatus, target: string) {
  if (target.startsWith("left.") || target.startsWith("right.")) return;
  const pair = status.factory[target] ?? status.factory[linked(target)];
  if (!pair || !status.flx.length) return;
  const input = { port: status.flx[0], status: pair[0], number: pair[1] };
  if (
    Object.values(status.bindings).some(
      (k) =>
        k.status === input.status &&
        k.number === input.number &&
        k.port === input.port,
    )
  )
    return;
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

export const zones = ["", "left", "right", ..."abcdefgh", "mix"];
const switches = ["mix.nextleft", "mix.nextright"];
const isDirect = (k: string) => /^mix\.select(left|right)[1-8]$/.test(k);
const ordered = [
  ...switches,
  ...targets.filter(isDirect),
  ...targets.filter((k) => !switches.includes(k) && !isDirect(k)),
];
function matchesBinding(needle: string, k: string, label: string) {
  const text = (
    label +
    " " +
    k +
    (switches.includes(k) || isDirect(k)
      ? " switch swap cycle select layer change decks button"
      : "")
  ).toLowerCase();
  const words = text.split(/[^a-z0-9]+/);
  return needle
    .split(/\s+/)
    .every((t) => text.includes(t) || words.some((w) => similar(t, w)));
}
function hiddenPad(status: MapStatus, k: string, assigned: boolean) {
  if (!k.includes(".pad")) return false;
  if (modeOf(k) === "button" && !status.bindings[k] && assigned) return true;
  return k.includes(".padhold") && !!status.bindings[linked(k)];
}

export function Bindings({
  status,
  select,
  zone,
}: {
  status: MapStatus;
  select: (key: string) => void;
  zone: string;
}) {
  const [search, set] = useState("");
  const [kind, filter] = useState("assigned");
  const selected = status.session?.target;
  const needle = search.toLowerCase().trim();
  const byName = ordered
    .filter(
      (k) =>
        !zone ||
        k.startsWith(zone + ".") ||
        k === "mix.next" + zone ||
        (isDirect(k) && k.startsWith("mix.select" + zone)),
    )
    .flatMap((k) => {
      const binding = custom(status, k),
        factory = native(status, k);
      const entry = binding || factory;
      if (
        isDirect(k) &&
        !binding &&
        !status.layout?.[
          k.startsWith("mix.selectleft") ? "left" : "right"
        ].includes(Number(k.slice(-1)))
      )
        return [];
      if (hiddenPad(status, k, !!entry)) return [];
      if (
        (kind === "factory" && (!factory || binding)) ||
        (kind === "mine" && !binding) ||
        (kind === "assigned" &&
          !entry &&
          !needle &&
          zone !== "left" &&
          zone !== "right" &&
          !k.startsWith("mix.next"))
      )
        return [];
      const label = bindingName(k);
      const origin = binding ? "Custom" : factory ? "Built-in" : "Unassigned";
      const label2 = entry ? device(status, entry) + " · " + wire(entry) : "";
      if (
        needle &&
        !matchesBinding(needle, k, label + " " + label2 + " " + origin)
      )
        return [];
      return [{ k, label, entry, label2, origin, binding }];
    });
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
            {needle ? "All matches" : "Assigned"}
          </option>
          <option value="mine">Custom</option>
          <option value="factory">Built-in</option>
          <option value="all">All controls</option>
        </select>
      </div>
      <div className="bindRows" key={zone + kind + needle}>
        {byName.map(({ k, label, entry, label2, origin, binding }) => (
          <button
            key={k}
            className="bare bindRow"
            data-id={"binding-" + k}
            aria-pressed={selected === k}
            onClick={() => select(k)}
          >
            <span data-hint-clip>{label}</span>
            <span data-hint-clip>{entry ? label2 : ""}</span>
            <small className={binding ? "custom" : ""}>{origin}</small>
            <Icon name="arrow" size={14} />
          </button>
        ))}
        {!byName.length && (
          <div className="noneFound">
            {needle ? "No matches" : "No bindings"}{" "}
            <button
              className="bare"
              onClick={() => {
                filter("all");
                set("");
              }}
            >
              Show all controls
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
