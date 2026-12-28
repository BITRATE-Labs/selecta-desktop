import {
  createContext,
  useMemo,
  useContext,
  type ComponentProps,
  type CSSProperties,
} from "react";
import { useChoices } from "./control-choices";
import { lockedTarget, mismatch, policyFor } from "./pickup-rules";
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
function pickupHint(
  behavior: MidiPosition["pickup"],
  ghost: number,
  value: number,
) {
  if (behavior === "zero") return "Catch · Bring the fader to zero first";
  if (behavior === "instant")
    return "Instant · The next movement sets the live value";
  return ghost < value
    ? "Catch · Raise the controller to meet the live value"
    : "Catch · Lower the controller to meet the live value";
}

export function usePhysical(
  key: string | undefined,
  value: number,
  parked = false,
) {
  const { positions, mapped } = useContext(PhysicalContext);
  const p = useChoices();
  const pos = key ? positions?.[key] : undefined;
  const ghost = p.ghosts ? mismatch(pos, value, parked) : undefined;
  const locked = !!key && lockedTarget(policyFor(p, key), mapped, key);
  const behavior = pos?.pickup ?? (pos?.waiting ? "catch" : "instant");
  const pickup =
    ghost === undefined
      ? undefined
      : behavior === "instant"
        ? "instant"
        : "catch";
  const hint = [
    locked && "Hardware only",
    ghost !== undefined && pickupHint(behavior, ghost, value),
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
