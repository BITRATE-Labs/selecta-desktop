import type { Ref } from "react";
import { SelectaMark } from "../selecta-mark";
import "./panel.css";

/** Ask in the bottom bar where the chat itself isn't there yet. */
export default function AskButton({
  open,
  off,
  hint = "Assistant",
  onClick,
  ref,
}: {
  open?: boolean;
  /** This account or connection has no Ask right now. */
  off?: boolean;
  hint?: string;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      ref={ref}
      data-id="assistant"
      data-agent-secret=""
      data-off={off || undefined}
      aria-label="Assistant"
      aria-pressed={open}
      className="bare askToggle"
      onClick={onClick}
      data-hint={hint}
    >
      <SelectaMark />
      <span>Ask</span>
    </button>
  );
}
