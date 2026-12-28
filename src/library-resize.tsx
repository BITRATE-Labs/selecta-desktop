import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  DisplayPreset,
  presetDefaults,
  type Layout,
  type Update,
  type View,
} from "./layout";
import type { LibraryPlacement } from "./workspace-splits";

export const SideLibrary = createContext(false);

/** `shown` also while a closed library slides out. `away` is below the window. */
export function useSlide(open: boolean) {
  const [here, set] = useState(open);
  useLayoutEffect(() => {
    if (open) {
      // The decks take their new size first. It moves when that is done.
      let id = requestAnimationFrame(() => {
        id = requestAnimationFrame(() => set(true));
      });
      return () => cancelAnimationFrame(id);
    }
    let waiting = true;
    const slides = document.querySelector(".crate")?.getAnimations() ?? [];
    void Promise.allSettled(slides.map((a) => a.finished)).then(
      () => waiting && set(false),
    );
    return () => {
      waiting = false;
    };
  }, [open]);
  return { shown: open || here, away: open !== here };
}

// Stored sizes are at the default text size.
const scale = () =>
  Number(
    getComputedStyle(document.documentElement).getPropertyValue("--text-scale"),
  ) || 1;
type Drag = {
  id: number;
  start: number;
  size: number;
  saved: number;
  grip: HTMLElement;
};
export function LibraryDivider({
  layout,
  mode,
  patch,
  dock = "below",
  upper = false,
}: {
  layout: Layout;
  mode: View;
  patch: Update;
  dock?: LibraryPlacement;
  upper?: boolean;
}) {
  const drag = useRef<Drag | null>(null);
  const preset = useContext(DisplayPreset);
  const stack = mode === "stack" && layout.detail;
  const side = !upper && (dock === "left" || dock === "right");
  const key = side ? "libraryWidth" : stack ? "waveHeight" : "height";
  const min = side ? 20 : stack ? 84 : 266,
    max = side ? 48 : stack ? 360 : 750;
  const sign = (
    upper ? layout.waveDock === "below" : dock === "above" || dock === "right"
  )
    ? -1
    : 1;
  const position = (e: { clientX: number; clientY: number }) =>
    side ? e.clientX : e.clientY;
  const size = layout[key];
  const set = (v: number) =>
    patch({ [key]: Math.max(min, Math.min(max, Math.round(v))) });
  const actual = (el: HTMLElement) => {
    if (side) {
      const body = el.parentElement;
      const crate = body?.querySelector(".crate");
      return body && crate
        ? (crate.getBoundingClientRect().width /
            body.getBoundingClientRect().width) *
            100
        : size;
    }
    const panel = el
      .closest("main")
      ?.querySelector(stack ? ".stacked" : ".performance");
    return panel ? panel.getBoundingClientRect().height / scale() : size;
  };
  const stop = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    d.grip.classList.remove("dragging");
    if (d.grip.hasPointerCapture(d.id)) d.grip.releasePointerCapture(d.id);
  };
  useEffect(() => {
    window.addEventListener("blur", stop);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
    };
  }, [layout.locked, stack, dock, sign]);
  const label = side
    ? "Resize library width"
    : upper
      ? "Resize waveforms"
      : stack
        ? "Resize library and waveforms"
        : "Resize library and decks";
  const name = upper ? "resize-waves" : "resize-library";
  if (layout.locked)
    return <div aria-hidden className="divider fixed" data-id={name} />;
  return (
    <div
      className="divider"
      role="separator"
      data-id={name}
      aria-label={label}
      aria-orientation={side ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={
        side
          ? size + "% library"
          : size + " px " + (stack ? "waveform stack" : "decks")
      }
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        const grip = e.currentTarget;
        if (e.isTrusted) grip.setPointerCapture(e.pointerId);
        grip.classList.add("dragging");
        grip.focus({ preventScroll: true });
        drag.current = {
          id: e.pointerId,
          grip,
          start: position(e),
          size: actual(grip),
          saved: size,
        };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id === e.pointerId && !layout.locked)
          set(
            d.size +
              (sign * (position(e) - d.start)) /
                (side
                  ? (d.grip.parentElement?.getBoundingClientRect().width ??
                      window.innerWidth) / 100
                  : scale()),
          );
      }}
      onPointerUp={(e) => {
        if (drag.current?.id === e.pointerId) stop();
      }}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(e) => {
        if (e.key === "Escape" && drag.current) {
          set(drag.current.saved);
          stop();
        } else if (e.key === "Home") set(min);
        else if (e.key === "End") set(max);
        else if (
          side
            ? e.key === "ArrowLeft" || e.key === "ArrowRight"
            : e.key === "ArrowDown" || e.key === "ArrowUp"
        )
          set(
            actual(e.currentTarget) +
              sign *
                (e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1) *
                (e.shiftKey ? 1 : side ? 3 : 12),
          );
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={() => set(presetDefaults(preset, mode)[key])}
    >
      <i />
    </div>
  );
}
