import { useId, useRef } from "react";
import type { KeyMode } from "./master-filters";
import { displayKey, keyPairs } from "./music";

export function KeyPicker({
  label,
  mode = 0,
  setMode,
  following,
  value,
  camelot,
  keys,
  change,
}: {
  label: string;
  following?: boolean;
  mode?: KeyMode;
  setMode: (mode: KeyMode) => void;
  value: string;
  camelot: boolean;
  keys: string[];
  change: (v: string) => void;
}) {
  const id = useId(),
    popup = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const format = (k: string) =>
    k
      .split("/")
      .map((x) => displayKey(x, camelot))
      .join(" / ");
  const choices =
    mode === 0
      ? keyPairs
      : keyPairs.map((_, i) => String(i + 1) + (mode === 1 ? "A" : "B"));
  const other = keys
    .map((k) => displayKey(k))
    .filter((k) => !/^([1-9]|1[012])[AB]$/.test(k));
  function pick(key: string) {
    change(key);
    popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }
  function position() {
    const el = popup.current!,
      r = trigger.current!.getBoundingClientRect();
    el.style.left =
      Math.max(6, Math.min(r.left, innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top =
      Math.max(
        6,
        Math.min(
          innerHeight - el.offsetHeight - 6,
          r.bottom + el.offsetHeight + 10 <= innerHeight
            ? r.bottom + 4
            : r.top - el.offsetHeight - 4,
        ),
      ) + "px";
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="keyTrigger"
        value={value}
        aria-label={label}
        aria-haspopup="dialog"
        popoverTarget={id}
      >
        <span>{value ? format(value) : "All keys"}</span>
        <span aria-hidden="true">⌄</span>
      </button>
      <div
        id={id}
        ref={popup}
        popover="auto"
        className="keyPicker"
        role="dialog"
        aria-label="Filter by key"
        onToggle={(e) => {
          if (e.currentTarget.matches(":popover-open")) {
            position();
            (
              e.currentTarget.querySelector<HTMLButtonElement>(
                ".keyGrid [aria-pressed=true]",
              ) ??
              e.currentTarget.querySelector<HTMLButtonElement>(
                ".keyGrid button",
              )
            )?.focus({ preventScroll: true });
          }
        }}
        onKeyDown={(e) => {
          if (
            !(e.target instanceof HTMLButtonElement) ||
            !e.target.closest(".keyGrid")
          )
            return;
          const buttons = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>(
              ".keyGrid button",
            ),
          );
          const delta = (
            {
              ArrowUp: -4,
              ArrowDown: 4,
              ArrowLeft: -1,
              ArrowRight: 1,
            } as Record<string, number>
          )[e.key];
          if (delta) {
            e.preventDefault();
            e.stopPropagation();
            buttons[
              (buttons.indexOf(e.target) + delta + buttons.length) %
                buttons.length
            ].focus();
          }
        }}
      >
        <div className="keyModes">
          {(camelot
            ? ["A & B", "A only", "B only"]
            : ["Both", "Minor", "Major"]
          ).map((text, i) => (
            <button
              type="button"
              key={i}
              data-mode={i}
              aria-pressed={mode === i}
              onClick={() => setMode(i as KeyMode)}
            >
              {text}
            </button>
          ))}
        </div>
        <div className="keyGrid">
          {choices.map((k) => (
            <button
              type="button"
              key={k}
              data-key={k}
              aria-pressed={
                value === k ||
                (mode === 0 && !!value && k.split("/").includes(value))
              }
              onClick={() => pick(k)}
            >
              {format(k)}
            </button>
          ))}
        </div>
        {other.length > 0 && (
          <div className="keyOther">
            {other.map((k) => (
              <button
                type="button"
                key={k}
                aria-pressed={value === k}
                onClick={() => pick(k)}
              >
                {k}
              </button>
            ))}
          </div>
        )}
        <div className="keyActions">
          <span>
            {following
              ? "Following master key"
              : value
                ? format(value)
                : "All keys"}
          </span>
          <button
            type="button"
            disabled={!value && !following}
            data-key=""
            onClick={() => pick("")}
          >
            Clear key filter
          </button>
        </div>
      </div>
    </>
  );
}
