import { hintAddsInfo } from "./hint-rules";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function hint(label: string, text: string) {
  return { "data-hint": label, "aria-description": text };
}

// data-hint-clip shows the element's own text, only while it is cut off.
function hinted(el: Element): HTMLElement | null {
  const found = el.closest<HTMLElement>("[data-hint],[data-hint-clip]");
  if (!found || found.dataset.hint != null) return found;
  if (found.scrollWidth > found.clientWidth) return found;
  return found.parentElement && hinted(found.parentElement);
}

// Attach to the control, outside the deck's clipping boundary. Prefer the
// space below the pointer. Never park help on the incoming detail lanes.
export function placeCard(card: HTMLElement, anchor: HTMLElement) {
  const b = anchor.getBoundingClientRect();
  const edge = 10;
  const top =
    document.querySelector(".stacked")?.getBoundingClientRect().bottom ?? 0;
  const left = Math.max(
    edge,
    Math.min(
      b.left + b.width / 2 - card.offsetWidth / 2,
      innerWidth - card.offsetWidth - edge,
    ),
  );
  card.style.left = left + "px";
  const bottom = b.bottom + 8;
  const above = b.top - card.offsetHeight - 8;
  card.style.top =
    (bottom + card.offsetHeight + edge <= innerHeight
      ? bottom
      : Math.max(top + 4, above)) + "px";
  const style = getComputedStyle(anchor);
  for (const prop of ["--color", "--a", "--b", "--c", "--d"])
    card.style.setProperty(prop, style.getPropertyValue(prop));
}

export function DeckHints() {
  const [anchor, show] = useState<HTMLElement>();
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer = 0;
    let active: HTMLElement | undefined;
    let suppress: HTMLElement | null = null;
    let x = 0,
      y = 0;
    const clear = () => {
      if (!active) return;
      window.clearTimeout(timer);
      active = undefined;
      show(undefined);
    };
    // An open dialog keeps hints to itself.
    const blocked = (el: HTMLElement) =>
      document.querySelector(".tempoMenu,.learning") ||
      (document.querySelector("dialog[open]") && !el.closest("dialog[open]"));
    const enter = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const button = hinted(t);
      if (button !== suppress) suppress = null;
      if (!button || button === suppress || blocked(button)) {
        clear();
        return;
      }
      const keyboard = e.type === "focusin";
      if (keyboard && !button.matches(":focus-visible")) return;
      if (e instanceof PointerEvent && (e.buttons || e.pointerType === "touch"))
        return;
      if (active === button) {
        if (
          !(e instanceof PointerEvent) ||
          Math.hypot(e.clientX - x, e.clientY - y) < 5
        )
          return;
      }
      if (e instanceof PointerEvent) {
        x = e.clientX;
        y = e.clientY;
      }
      clear();
      active = button;
      timer = window.setTimeout(
        () => {
          if (!button.isConnected || active !== button || blocked(button))
            return;
          // Check rendered text only after dwell. Collapsed labels can leave an
          // icon as the only visible cue even when textContent is nonempty.
          const detail = button.hasAttribute("data-key-hint")
            ? ""
            : (button.getAttribute("aria-description") ?? "");
          const clipped = (el: HTMLElement) =>
            el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0;
          if (
            hintAddsInfo(
              button.dataset.hint ?? button.textContent ?? "",
              button.innerText,
              detail,
              clipped(button),
            ) ||
            Array.from(
              button.querySelectorAll<HTMLElement>("span,strong,b,small"),
            ).some(clipped)
          )
            show(button);
        },
        keyboard ? 300 : 800,
      );
    };
    const leave = (e: PointerEvent) => {
      if (
        active &&
        (!(e.relatedTarget instanceof Node) ||
          !active.contains(e.relatedTarget))
      )
        clear();
    };
    function cancel(e: Event) {
      suppress = e.target instanceof Element ? hinted(e.target) : null;
      clear();
    }
    const moved = (e: PointerEvent) => {
      if (active && e.pointerType === "mouse") enter(e);
    };
    document.addEventListener("pointermove", moved);
    document.addEventListener("wheel", cancel, true);
    document.addEventListener("pointerover", enter);
    document.addEventListener("pointerout", leave);
    document.addEventListener("focusin", enter);
    document.addEventListener("focusout", clear);
    document.addEventListener("pointerdown", cancel, true);
    document.addEventListener("keydown", cancel, true);
    document.addEventListener("scroll", clear, true);
    window.addEventListener("blur", clear);
    window.addEventListener("resize", clear);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointermove", moved);
      document.removeEventListener("wheel", cancel, true);
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("focusin", enter);
      document.removeEventListener("focusout", clear);
      document.removeEventListener("pointerdown", cancel, true);
      document.removeEventListener("keydown", cancel, true);
      document.removeEventListener("scroll", clear, true);
      window.removeEventListener("blur", clear);
      window.removeEventListener("resize", clear);
    };
  }, []);
  useLayoutEffect(() => {
    if (!anchor || !tip.current) return;
    placeCard(tip.current, anchor);
    const watcher = new ResizeObserver(() => {
      if (!anchor.isConnected || !anchor.offsetWidth) show(undefined);
    });
    watcher.observe(anchor);
    return () => watcher.disconnect();
  }, [anchor, anchor?.dataset.hint]);
  if (!anchor) return null;
  return createPortal(
    <div ref={tip} className="deckHint" role="tooltip">
      <strong>{anchor.dataset.hint ?? anchor.textContent}</strong>
      {!anchor.hasAttribute("data-key-hint") &&
        anchor.getAttribute("aria-description")}
    </div>,
    anchor.closest("dialog[open],:popover-open") ?? document.body,
  );
}
