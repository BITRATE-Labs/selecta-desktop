import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DisplayPreset, type Layout, type Update, type View } from "./layout";
import type { LibraryPlacement } from "./workspace-splits";

import { rules } from "./settings-registry";
import { layoutKey } from "./settings-values";
import { reset } from "./reset-setting";

export const SideLibrary = createContext(false);

/** Keep the library mounted for the exit transition. CSS starts the entry
 * on the first layout, so opening never waits for two more frames to paint. */
export function useSlide(open: boolean) {
  const [state, set] = useState<"initial" | "closed" | "enter">(
    open ? "initial" : "closed",
  );
  if (open && state === "closed") set("enter");
  useLayoutEffect(() => {
    if (open || state === "closed") return;
    let waiting = true;
    const slides = document.querySelector(".crate")?.getAnimations() ?? [];
    void Promise.allSettled(slides.map((a) => a.finished)).then(
      () => waiting && set("closed"),
    );
    return () => {
      waiting = false;
    };
  }, [open, state]);
  return {
    shown: open || state !== "closed",
    slide: !open ? "away" : state === "initial" ? "" : "enter",
  } as const;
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
function dividerAxis(
  dock: LibraryPlacement,
  upper: boolean,
  waves?: Layout["waveDock"],
) {
  const side = dock === "left" || dock === "right";
  if (side && !upper)
    return {
      key: "libraryWidth",
      min: 20,
      max: 48,
      label: "Resize library width",
      sign: dock === "right" ? -1 : 1,
    } as const;
  // The library edge moves the neighbouring band. The inner divider
  // sizes the other band. With a side library, waves share the full height.
  const sign = (side ? waves === "below" : dock === "above") ? -1 : 1;
  if (waves && (upper ? waves !== dock : waves === dock))
    return {
      key: "waveHeight",
      min: 84,
      max: rules["view.waveHeight"].max ?? 640,
      sign,
      label: upper ? "Resize waveforms" : "Resize library and waveforms",
    } as const;
  return {
    key: "height",
    min: 266,
    max: 750,
    sign,
    label: upper ? "Resize decks" : "Resize library and decks",
  } as const;
}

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
  const { key, min, max, label, sign } = dividerAxis(
    dock,
    upper,
    stack ? layout.waveDock : undefined,
  );
  const side = key === "libraryWidth";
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
      ?.querySelector(key === "waveHeight" ? ".stacked" : ".desk");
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
  }, [layout.locked, key, dock, sign]);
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
          : size + " px " + (key === "waveHeight" ? "waveform stack" : "decks")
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
      onDoubleClick={() => reset([layoutKey(key, preset, mode)])}
    >
      <i />
    </div>
  );
}
