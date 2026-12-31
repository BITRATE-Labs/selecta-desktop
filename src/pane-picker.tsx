import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { paneIndices, splitNames } from "./library-state";
import { useRoomPopover } from "./use-room-popover";

/** Turns Auto on. While it is on: which panes it shows. */
export function AutoPanes({
  on,
  shown,
  choose,
  toggle,
  reset,
  label,
}: {
  on: boolean;
  shown: number[];
  choose: () => void;
  toggle: (n: number) => void;
  /** Only once the DJ chose panes for this space. */
  reset?: () => void;
  label: (n: number) => string;
}) {
  const id = useId();
  const { trigger, panel } = useRoomPopover("above");
  const [open, setOpen] = useState(false);
  const hidden = on ? paneIndices.length - shown.length : 0;
  const name = splitNames.fit + (hidden ? " · " + hidden + " hidden" : "");
  return (
    <>
      <button
        ref={trigger}
        className="autoPanes"
        data-id="panes-fit"
        aria-pressed={on}
        aria-label={name}
        aria-haspopup={on ? "dialog" : undefined}
        aria-expanded={on ? open : undefined}
        data-hint={open ? undefined : name}
        popoverTarget={on ? id : undefined}
        onClick={(e) => {
          if (on) return;
          e.preventDefault();
          choose();
        }}
      >
        <Icon name="fit" size={17} />
        {hidden > 0 && <small>{hidden}</small>}
      </button>
      {createPortal(
        <div
          ref={panel}
          id={id}
          popover="auto"
          role="group"
          aria-label="Panes"
          className={open ? "menuList presetMenu panePicker" : ""}
          onBeforeToggle={(e) => setOpen(e.newState === "open")}
        >
          {paneIndices.map((n) => {
            const on = shown.includes(n);
            return (
              <button
                key={n}
                data-id={"show-pane-" + n}
                role="checkbox"
                aria-checked={on}
                disabled={on && shown.length === 1}
                onClick={() => toggle(n)}
              >
                <b>{n + 1}</b>
                <span>{label(n)}</span>
                {on && <Icon name="check" size={16} />}
              </button>
            );
          })}
          {reset && (
            <button data-id="reset-panes" onClick={reset}>
              <Icon name="reset" size={16} /> Reset
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
