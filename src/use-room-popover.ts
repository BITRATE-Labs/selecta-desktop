import { useLayoutEffect, useRef } from "react";

// Room controls can live in a scrolling dialog or in the browser player.
// Measure the actual menu at the chosen text size. A closed popover has no box.
export function useRoomPopover(prefer: "above" | "below") {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = panel.current!;
    const button = trigger.current!;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      const top = anchor.top - height - 6;
      const bottom = anchor.bottom + 6;
      const limit = innerHeight - height - 8;
      const above = top >= 8 && (prefer === "above" || bottom > limit);
      menu.style.left =
        Math.max(8, Math.min(anchor.right, innerWidth - 8) - width) + "px";
      // A trigger can be partly outside a scrolled deck in either direction.
      menu.style.top =
        Math.max(8, Math.min(above ? top : bottom, limit)) + "px";
    };
    const stop = () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
    const observer = new ResizeObserver(() => {
      if (!menu.matches(":popover-open")) return stop();
      place();
      window.addEventListener("resize", place);
      window.addEventListener("scroll", place, true);
    });
    observer.observe(menu);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [prefer]);
  return { trigger, panel };
}
