import { useCallback, useEffect, useRef, useState } from "react";
import { complain, type Undo } from "./api";

// The newest removal, until its message goes.
export function UndoToast() {
  const [offer, set] = useState<Undo>();
  const [count, next] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const back = useRef<EventTarget | null>(null);
  // Other messages stay for 3.2 seconds. The mouse or focus holds this one.
  const wait = useCallback(() => {
    window.clearInterval(timer.current);
    // Ask again while held: a finger leaves no pointer event behind.
    timer.current = window.setInterval(() => {
      if (box.current?.matches(":hover,:focus-within")) return;
      window.clearInterval(timer.current);
      set(undefined);
    }, 5000);
  }, []);
  useEffect(() => {
    const show = (e: Event) => {
      set((e as CustomEvent<Undo>).detail);
      next((n) => n + 1);
      wait();
    };
    // Nothing has the focus once the last row of a list is deleted.
    const key = (e: KeyboardEvent) => {
      const button = box.current?.querySelector("button");
      const from = e.target as Element;
      if (
        !button ||
        !e.isTrusted ||
        e.altKey ||
        e.shiftKey ||
        document.querySelector("dialog[open]")
      )
        return;
      if (e.ctrlKey) {
        if (
          e.key.toLowerCase() === "z" &&
          !from.closest("input,textarea,[contenteditable]")
        ) {
          // Edge would also undo the last typing in a text field.
          e.preventDefault();
          button.click();
        }
      } else if (e.key === "Tab" && from.matches("body,.songs *")) {
        // The message follows the list, not the hundred controls after it.
        e.preventDefault();
        button.focus();
      }
    };
    window.addEventListener("undo-offer", show);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("undo-offer", show);
      window.clearInterval(timer.current);
    };
  }, [wait]);
  return (
    <div
      className={offer && "toast undoToast"}
      ref={box}
      onPointerLeave={wait}
      onBlur={wait}
    >
      {/* Always in the page: screen readers miss a region that comes with its text. */}
      <span role="status">
        {offer && <span key={count}>{offer.text}</span>}
      </span>
      {offer && (
        <button
          data-id="undo"
          // A click leaves the focus in the list.
          onMouseDown={(e) => e.preventDefault()}
          onFocus={(e) => (back.current = e.relatedTarget)}
          onClick={(e) => {
            if (
              e.currentTarget === document.activeElement &&
              back.current instanceof HTMLElement
            )
              back.current.focus();
            set(undefined);
            offer.undo().catch(complain);
          }}
        >
          Undo
        </button>
      )}
    </div>
  );
}
