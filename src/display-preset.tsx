import { useId, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { presetNames, presets, type Preset } from "./layout";
import { useRoomPopover } from "./use-room-popover";

const icons = {
  keyboard: "keyboard",
  controller: "midi",
  review: "takes",
  practice: "loop",
} as const;

export function DisplayPresetPicker({
  preset,
  choose,
  disabled,
}: {
  preset: Preset;
  choose: (value: Preset) => void;
  disabled: boolean;
}) {
  const id = useId();
  const { trigger, panel } = useRoomPopover("below");
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (disabled) panel.current?.hidePopover();
  }, [disabled, panel]);
  function dismiss() {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="presetPicker"
        aria-label="Display preset"
        aria-description={presetNames[preset]}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        data-id="display-preset"
        data-hint={open ? undefined : "Display preset · " + presetNames[preset]}
        disabled={disabled}
        popoverTarget={id}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.stopPropagation();
          e.preventDefault();
          panel.current?.showPopover();
        }}
      >
        <Icon name={icons[preset]} size={17} />
        <Icon name="down" size={14} />
      </button>
      {createPortal(
        <div
          ref={panel}
          id={id}
          popover="auto"
          role="menu"
          aria-label="Display preset"
          className={open ? "menuList presetMenu" : "presetMenu"}
          onBeforeToggle={(e) => setOpen(e.newState === "open")}
          onToggle={(e) => {
            if (e.newState === "open")
              e.currentTarget
                .querySelector<HTMLButtonElement>('[aria-checked="true"]')
                ?.focus({ preventScroll: true });
          }}
          onBlur={(e) => {
            if (
              e.relatedTarget &&
              !e.currentTarget.contains(e.relatedTarget) &&
              e.relatedTarget !== trigger.current
            )
              e.currentTarget.hidePopover();
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              e.preventDefault();
              dismiss();
              return;
            }
            const items = Array.from(
              e.currentTarget.querySelectorAll("button"),
            );
            const i = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next: Record<string, number> = {
              ArrowDown: (i + 1) % items.length,
              ArrowUp: (i + items.length - 1) % items.length,
              Home: 0,
              End: items.length - 1,
            };
            const target = items[next[e.key]];
            if (target) {
              e.preventDefault();
              target.focus();
            }
          }}
          onKeyUp={(e) => e.stopPropagation()}
        >
          {presets.map((p) => (
            <button
              type="button"
              key={p}
              data-id={"display-preset-" + p}
              role="menuitemradio"
              aria-checked={p === preset}
              tabIndex={p === preset ? 0 : -1}
              disabled={disabled}
              onClick={() => {
                dismiss();
                choose(p);
              }}
            >
              <Icon name={icons[p]} size={16} />
              {presetNames[p]}
              {p === preset && <Icon name="check" size={16} />}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
