import { hintAddsInfo } from "./hint-rules";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function hint(label: string, text?: string) {
  return { "data-hint": label, "aria-description": text };
}

// A button with only an icon shows the name it already has.
const iconName = (el: HTMLElement) =>
  el.innerText.trim() ? null : el.getAttribute("aria-label");
const hintOf = (el: HTMLElement) => el.dataset.hint ?? iconName(el);

// data-hint-clip shows the element's own text, only while it is cut off.
function hinted(el: Element): HTMLElement | null {
  const button = el.closest<HTMLElement>("button[aria-label]");
  const found = el.closest<HTMLElement>("[data-hint],[data-hint-clip]");
  if (button && !button.contains(found) && iconName(button)) return button;
  if (!found || found.dataset.hint != null) return found;
  if (found.scrollWidth > found.clientWidth) return found;
  return found.parentElement && hinted(found.parentElement);
}

const edge = 10;
export function centerCard(card: HTMLElement, x: number) {
  const width = card.getBoundingClientRect().width;
  card.style.left =
    Math.max(edge, Math.min(x - width / 2, innerWidth - width - edge)) + "px";
}

// Attach to the control, outside the deck's clipping boundary. Prefer the
// space below the pointer. Never park help on the incoming detail lanes.
export function placeCard(
  card: HTMLElement,
  anchor: HTMLElement,
  pointerX?: number,
) {
  const b = anchor.getBoundingClientRect();
  const top =
    document.querySelector(".stacked")?.getBoundingClientRect().bottom ?? 0;
  centerCard(card, pointerX ?? b.left + b.width / 2);
  const bottom = b.bottom + 8;
  // Keyboard and agent actions can open a card while the workspace is
  // scrolled away from its trigger. Keep the card in the visible window.
  const ceiling = innerHeight - card.offsetHeight - edge;
  const above = Math.min(ceiling, b.top - card.offsetHeight - 8);
  card.style.top =
    Math.max(
      edge,
      bottom <= ceiling ? bottom : Math.max(Math.min(top + 4, ceiling), above),
    ) + "px";
  const style = getComputedStyle(anchor);
  for (const prop of ["--color", "--a", "--b", "--c", "--d"])
    card.style.setProperty(prop, style.getPropertyValue(prop));
}

// A steady mouse keeps the current dwell timer. Touch and dragging never start one.
function canShowHint(
  e: Event,
  button: HTMLElement,
  active: HTMLElement | undefined,
  x: number,
  y: number,
) {
  if (e.type === "focusin" && !button.matches(":focus-visible")) return false;
  if (!(e instanceof PointerEvent)) return active !== button;
  if (e.buttons || e.pointerType === "touch") return false;
  return active !== button || Math.hypot(e.clientX - x, e.clientY - y) >= 5;
}

export function DeckHints() {
  const [anchor, show] = useState<HTMLElement>();
  const [, refresh] = useState(0);
  // A stationary pointer can outlast a changing meter. Watch only the
  // active hint, not the entire desk or its snapshot stream.
  useLayoutEffect(() => {
    if (!anchor) return;
    const observer = new MutationObserver(() => refresh((n) => n + 1));
    observer.observe(anchor, {
      attributeFilter: ["aria-description", "aria-label", "data-hint"],
    });
    return () => observer.disconnect();
  }, [anchor]);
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
      if (!canShowHint(e, button, active, x, y)) return;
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
              hintOf(button) ?? button.textContent ?? "",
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
        // A row of pictures is read by pointing along it.
        button.hasAttribute("data-hint-soon") ? 150 : keyboard ? 300 : 800,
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
  const detail = anchor?.getAttribute("aria-description");
  useLayoutEffect(() => {
    if (!anchor || !tip.current) return;
    placeCard(tip.current, anchor);
    const watcher = new ResizeObserver(() => {
      if (!anchor.isConnected || !anchor.offsetWidth) show(undefined);
    });
    watcher.observe(anchor);
    return () => watcher.disconnect();
  }, [anchor, anchor?.dataset.hint, detail]);
  if (!anchor) return null;
  // The portal leaves the source's protected subtree when it opens.
  const secret = "[data-agent-secret]";
  return createPortal(
    <div
      ref={tip}
      className="deckHint"
      role="tooltip"
      data-agent-secret={
        anchor.closest(secret) || anchor.querySelector(secret)
          ? true
          : undefined
      }
    >
      <strong>{hintOf(anchor) ?? anchor.textContent}</strong>
      {!anchor.hasAttribute("data-key-hint") && detail}
    </div>,
    anchor.closest("dialog[open],:popover-open") ?? document.body,
  );
}
