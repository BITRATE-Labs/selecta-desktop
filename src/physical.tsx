import {
  createContext,
  useMemo,
  useContext,
  type ComponentProps,
  type CSSProperties,
} from "react";
import { response, type ResponseCurve } from "./input-curves";
import { useChoices } from "./control-choices";
import { lockedTarget, mismatch, pickupHint, policyFor } from "./pickup-rules";
import type { MidiPosition } from "./api";
export const PhysicalContext = createContext<{
  positions?: Record<string, MidiPosition>;
  mapped: readonly string[];
}>({ mapped: [] });
// Snapshot objects are fresh every tick. Keep memoized sliders asleep until an axis changes.
export function usePhysicalState(
  positions: Record<string, MidiPosition> | undefined,
  mapped: readonly string[],
) {
  const snapshot = JSON.stringify({ positions, mapped });
  return useMemo(
    () =>
      JSON.parse(snapshot) as {
        positions?: Record<string, MidiPosition>;
        mapped: readonly string[];
      },
    [snapshot],
  );
}
export function useLocked(key: string) {
  const { mapped } = useContext(PhysicalContext);
  return lockedTarget(policyFor(useChoices(), key), mapped, key);
}
function pickupMode(position: MidiPosition | undefined) {
  return position?.pickup ?? (position?.waiting ? "catch" : "instant");
}
export function usePhysical(
  key: string | undefined,
  value: number,
  parked = false,
  curve?: ResponseCurve,
) {
  const { positions, mapped } = useContext(PhysicalContext);
  const p = useChoices();
  const pos = key ? positions?.[key] : undefined;
  const physical =
    pos && curve ? { ...pos, value: response(pos.value, curve, true) } : pos;
  const ghost = p.ghosts ? mismatch(physical, value, parked) : undefined;
  const locked = !!key && lockedTarget(policyFor(p, key), mapped, key);
  const behavior = pickupMode(pos);
  const pickup =
    ghost === undefined
      ? undefined
      : behavior === "instant"
        ? "instant"
        : "catch";
  const hint = [
    locked && "Hardware only",
    ghost !== undefined && pickupHint(key, behavior, ghost, value),
  ]
    .filter(Boolean)
    .join(" · ");
  return { ghost, locked, hint, pickup };
}
export function PhysicalRange({
  target,
  ...props
}: ComponentProps<"input"> & { target: string }) {
  const { ghost, locked, hint, pickup } = usePhysical(
    target,
    (Number(props.value) - Number(props.min ?? 0)) /
      (Number(props.max ?? 1) - Number(props.min ?? 0)),
  );
  return (
    <span
      className="physicalRange"
      data-pickup={pickup}
      style={{ "--physical": ghost } as CSSProperties}
    >
      <input
        {...props}
        disabled={locked || props.disabled}
        data-hint={hint || undefined}
        aria-description={hint || props["aria-description"]}
      />
    </span>
  );
}
