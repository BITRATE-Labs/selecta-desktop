import { useLayoutEffect, useRef, type RefObject } from "react";
import { Icon } from "./icons";
import "./modal.css";

/** Most dialogs close the same way on Escape, the corner X, or a backdrop
 * click. Use explicit for drafts or decisions and locked during a commit. */
export type Dismissal = "any" | "explicit" | "locked";

export function useDismissal(
  source: RefObject<HTMLDialogElement | null> | HTMLDialogElement,
  close: () => void,
  policy: Dismissal = "any",
) {
  const latest = useRef({ close, policy });
  useLayoutEffect(() => {
    latest.current = { close, policy };
  });
  useLayoutEffect(() => {
    const el = "current" in source ? source.current : source;
    if (!el) return;
    el.dataset.dismissal = policy;
    let down: number | undefined;
    let released = false;
    function outside(e: MouseEvent) {
      if (!el || e.target !== el || e.button !== 0) return false;
      const b = el.getBoundingClientRect();
      return (
        e.clientX < b.left ||
        e.clientX >= b.right ||
        e.clientY < b.top ||
        e.clientY >= b.bottom
      );
    }
    function start(e: PointerEvent) {
      down = e.isPrimary && outside(e) ? e.pointerId : undefined;
      released = false;
    }
    function end(e: PointerEvent) {
      released = down === e.pointerId && outside(e);
      down = undefined;
    }
    function reset() {
      down = undefined;
      released = false;
    }
    function click(e: MouseEvent) {
      const dismiss = released && !e.defaultPrevented && outside(e);
      reset();
      if (dismiss && latest.current.policy === "any") latest.current.close();
    }
    function cancel(e: Event) {
      if (e.target !== el || e.defaultPrevented) return;
      // Otherwise the browser can hide a busy dialog behind React's back.
      e.preventDefault();
      if (latest.current.policy !== "locked") latest.current.close();
    }
    el.addEventListener("cancel", cancel);
    if (policy === "any") {
      el.addEventListener("pointerdown", start, true);
      el.addEventListener("pointerup", end, true);
      el.addEventListener("pointercancel", reset, true);
      el.addEventListener("click", click);
    }
    return () => {
      delete el.dataset.dismissal;
      el.removeEventListener("cancel", cancel);
      el.removeEventListener("pointerdown", start, true);
      el.removeEventListener("pointerup", end, true);
      el.removeEventListener("pointercancel", reset, true);
      el.removeEventListener("click", click);
    };
  }, [source, policy]);
}

export function DialogClose({
  close,
  policy = "any",
  id,
  label = "Close",
}: {
  close: () => void;
  policy?: Dismissal;
  id?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="modalDismiss"
      data-id={id}
      aria-label={label}
      disabled={policy === "locked"}
      onClick={close}
    >
      <Icon name="close" size={19} />
    </button>
  );
}
