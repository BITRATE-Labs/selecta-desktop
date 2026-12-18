import { useLayoutEffect, useRef, useState } from "react";
import { cuePaths, cueLabels, cueColors, type CueArt } from "./cue-art";
import { Icon } from "./icons";
import { placeCard } from "./deck-hints";

export function CueStyle({
  label,
  id,
  value,
  hot,
  loop,
  busy,
  apply,
}: {
  label: string;
  id: string;
  value?: CueArt;
  hot: boolean;
  loop: boolean;
  busy: boolean;
  apply: (look: CueArt | null) => Promise<void>;
}) {
  const anchor = useRef<HTMLButtonElement>(null),
    card = useRef<HTMLDivElement>(null);
  const initial: CueArt = value ?? {
    ink: hot ? "orange" : "red",
    icon: loop ? "loop" : "mark",
  };
  const [draft, edit] = useState(initial),
    [open, show] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const panel = card.current!,
      button = anchor.current!;
    const place = () => placeCard(panel, button);
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const save = async (art: CueArt | null) => {
    await apply(art);
    card.current?.hidePopover();
  };
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="cueColorButton"
        data-id={"style-" + id}
        aria-label={"Color and icon for " + label}
        aria-haspopup="dialog"
        aria-expanded={open}
        style={{ color: cueColors[initial.ink] }}
        disabled={busy}
        onClick={() => {
          edit(initial);
          card.current?.showPopover();
        }}
      >
        <Icon name={initial.icon} size={17} />
      </button>
      <div
        className="cueStyleCard"
        ref={card}
        popover="auto"
        role="dialog"
        aria-label={"Color and icon for " + label}
        onToggle={(e) => show(e.currentTarget.matches(":popover-open"))}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {open && (
          <>
            <div
              className="cueStyleCaption"
              style={{ color: cueColors[draft.ink] }}
            >
              <Icon name={draft.icon} size={18} />
              <strong>{label}</strong>
            </div>
            <div role="group" aria-label="Cue color">
              {(Object.keys(cueColors) as CueArt["ink"][]).map((ink) => (
                <button
                  key={ink}
                  type="button"
                  aria-label={ink}
                  data-id={"ink-" + ink}
                  aria-pressed={draft.ink === ink}
                  onClick={() => edit({ ...draft, ink })}
                >
                  <span style={{ background: cueColors[ink] }}>
                    {ink === draft.ink && <Icon name="check" size={15} />}
                  </span>
                </button>
              ))}
            </div>
            <div
              role="group"
              aria-label="Cue icon"
              style={{ color: cueColors[draft.ink] }}
            >
              {(Object.keys(cuePaths) as CueArt["icon"][]).map((icon) => (
                <button
                  key={icon}
                  type="button"
                  aria-label={cueLabels[icon]}
                  data-id={"icon-" + icon}
                  aria-pressed={draft.icon === icon}
                  onClick={() => edit({ ...draft, icon })}
                >
                  <Icon name={icon} size={18} />
                </button>
              ))}
            </div>
            <div className="cueStyleActions">
              <button
                className="bare"
                disabled={busy || !value}
                type="button"
                onClick={() => void save(null)}
              >
                Reset
              </button>
              <span className="grow" />
              <button
                className="primary"
                data-id="style-apply"
                type="button"
                disabled={busy}
                onClick={() => void save(draft)}
              >
                Apply
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
