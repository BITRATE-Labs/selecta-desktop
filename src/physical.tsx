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
  const hint = locked
    ? "Hardware only"
    : ghost === undefined
      ? ""
      : pos?.waiting
        ? "Catch the live value with the controller"
        : "Controller position shown in red";
  return { ghost, locked, hint };
}
export function PhysicalRange({
  target,
  ...props
}: ComponentProps<"input"> & { target: string }) {
  const { ghost, locked, hint } = usePhysical(
    target,
    Number(props.value) / Number(props.max ?? 1),
  );
  return (
    <input
      {...props}
      disabled={locked || props.disabled}
      data-hint={hint || undefined}
      className={ghost == null ? props.className : "physicalRange"}
      style={
        ghost == null
          ? props.style
          : ({ "--physical": ghost * 100 + "%" } as CSSProperties)
      }
    />
  );
}
