import { useEffect, useId, useRef } from "react";
import { effects, fxNames, type ColorFx } from "./api";
import { Icon } from "./icons";
import "./color-picker.css";

const knobs: Record<ColorFx, [string, string]> = {
  off: ["Bypass", "Bypass"],
  filter: ["Low pass", "High pass"],
  space: ["Dark room", "Bright room"],
  dub_echo: ["Dark dotted echo", "Bright ½-beat echo"],
  crush: ["Reduce bits", "Reduce sample rate"],
  pitch: ["Pitch down", "Pitch up"],
  noise: ["Dark noise", "Bright noise"],
};
export function colorHint(fx: ColorFx) {
  const [l, r] = knobs[fx];
  return fx === "off"
    ? "All Color knobs bypassed"
    : "Left · " + l + " / Right · " + r;
}
const paths = {
  off: "M12 2v9M6.5 5a9 9 0 1 0 11 0",
  filter: "M2 6h7c7 0 5 12 13 12M2 18h4",
  space: "M3 9v6M7 6v12M12 3v18M17 6v12M21 9v6",
  dub_echo: "M3 3v18M8 6v12M13 8v8M18 10v4M22 11v2",
  crush: "M2 17h5V7h5v10h5V7h5",
  pitch: "M3 18 18 3M9 3h9v9M13 20l8-8",
  noise: "M2 13l3-6 2 10 3-14 3 18 2-12 3 8 2-10 2 5",
};
function SymbolFx({ fx }: { fx: ColorFx }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[fx]} />
    </svg>
  );
}
export function ColorPicker({
  value,
  disabled,
  hint,
  onPick,
}: {
  value: ColorFx;
  disabled: boolean;
  hint: string;
  onPick: (fx: ColorFx) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (disabled) panel.current?.hidePopover();
  }, [disabled]);
  function option(fx: ColorFx) {
    const selected = fx === value;
    return (
      <button
        type="button"
        key={fx}
        value={fx}
        aria-pressed={selected}
        data-color-choice={fx}
        disabled={disabled}
        onClick={() => {
          panel.current?.hidePopover();
          trigger.current?.focus({ preventScroll: true });
          if (!disabled && !selected) onPick(fx);
        }}
      >
        <SymbolFx fx={fx} />
        {fxNames[fx]}
        {selected && <Icon name="check" size={13} />}
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="fxSelector"
        data-id="color-fx"
        data-midi={"mix.fx" + (value === "dub_echo" ? "dub" : value)}
        aria-label={"Color FX · " + fxNames[value]}
        aria-haspopup="dialog"
        data-hint={hint}
        disabled={disabled}
        value={value}
        ref={trigger}
        popoverTarget={id}
      >
        <span>FX</span>
        <strong>{fxNames[value]}</strong>
        <Icon name="down" size={13} />
      </button>
      <div
        popover="auto"
        className="colorPicker"
        id={id}
        ref={panel}
        role="dialog"
        aria-label="Color FX"
        onToggle={(e) => {
          const el = e.currentTarget;
          if (!el.matches(":popover-open")) return;
          const r = trigger.current!.getBoundingClientRect();
          el.style.left =
            Math.max(6, Math.min(innerWidth - el.offsetWidth - 6, r.left)) +
            "px";
          el.style.top =
            Math.max(
              6,
              Math.min(
                innerHeight - el.offsetHeight - 6,
                r.top >= el.offsetHeight + 10
                  ? r.top - el.offsetHeight - 5
                  : r.bottom + 5,
              ),
            ) + "px";
          el.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({
            preventScroll: true,
          });
        }}
        onKeyDown={(e) => {
          const delta = (
            {
              ArrowLeft: -1,
              ArrowRight: 1,
              ArrowUp: -2,
              ArrowDown: 2,
            } as Record<string, number>
          )[e.key];
          if (!delta || !(e.target instanceof HTMLButtonElement)) return;
          e.preventDefault();
          e.stopPropagation();
          const options = Array.from(
            e.currentTarget.querySelectorAll("button"),
          );
          const i = options.indexOf(e.target);
          options[Math.max(0, Math.min(options.length - 1, i + delta))].focus();
        }}
      >
        <div className="colorHead">
          <strong>Color FX</strong>
          {option("off")}
        </div>
        <div className="colorBank">
          {effects.filter((fx) => fx !== "off").map(option)}
        </div>
      </div>
    </>
  );
}
