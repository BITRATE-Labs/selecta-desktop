import type { KeyboardEvent } from "react";

const steps: Record<string, number> = {
  ArrowUp: -4,
  ArrowDown: 4,
  ArrowLeft: -1,
  ArrowRight: 1,
};

/** The arrow keys move between the eight pads, four in a row. */
export function movePad(e: KeyboardEvent<HTMLElement>, index: number) {
  const step = steps[e.key];
  if (!step) return;
  e.stopPropagation();
  e.preventDefault();
  const next = index + step;
  if (
    next < 0 ||
    next >= 8 ||
    (Math.abs(step) === 1 && Math.floor(next / 4) !== Math.floor(index / 4))
  )
    return;
  e.currentTarget
    .closest(".bankKeys")
    ?.querySelector<HTMLButtonElement>('[data-id$="-' + next + '"]')
    ?.focus();
}
