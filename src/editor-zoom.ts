import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { scrollZoom, zoomFrame, type AudioWindow } from "./visible-audio";

type Editor = {
  view: AudioWindow;
  length: number;
  minimum: number;
  changeView: (next: AudioWindow) => void;
};

function scale(event: WheelEvent) {
  const unit = event.deltaMode === 1 ? 36 : event.deltaMode === 2 ? 120 : 1;
  const pixels = event.deltaY * unit;
  const size = Math.abs(pixels);
  if (size >= 95 && size <= 125) return Math.sign(pixels);
  return Math.max(-3, Math.min(3, pixels / 120));
}

function install(plot: HTMLDivElement, read: () => Editor) {
  let frame = 0;
  let goal: AudioWindow | undefined;
  const stop = () => {
    cancelAnimationFrame(frame);
    goal = undefined;
  };
  function wheel(event: WheelEvent) {
    if (!event.deltaY || event.buttons || event.ctrlKey) return;
    const strip =
      event.target instanceof Element && event.target.closest(".editorStrip");
    const rail = strip || plot.querySelector(".editorDetail");
    if (!rail) return;
    event.preventDefault();
    const { view, length, minimum, changeView } = read();
    const box = rail.getBoundingClientRect();
    if (!box.width || !length) return;
    const ratio = Math.max(
      0,
      Math.min(1, (event.clientX - box.left) / box.width),
    );
    const requested = (goal ?? view).span * 2 ** scale(event);
    const next = scrollZoom(
      view,
      length,
      minimum,
      requested,
      ratio,
      rail.classList.contains("editorOverview"),
    );
    stop();
    if (next.start === view.start && next.span === view.span) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      changeView(next);
      return;
    }
    goal = next;
    const start = performance.now();
    const draw = (now: number) => {
      const current = zoomFrame(view, next, now - start);
      read().changeView(current);
      if (current === next) goal = undefined;
      else frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
  }
  plot.addEventListener("wheel", wheel, { passive: false });
  // Selecting a cue or grabbing a handle takes over immediately.
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("keydown", stop, true);
  return () => {
    stop();
    plot.removeEventListener("wheel", wheel);
    document.removeEventListener("pointerdown", stop, true);
    document.removeEventListener("keydown", stop, true);
  };
}

export function useEditorZoom(
  plot: RefObject<HTMLDivElement | null>,
  editor: Editor,
) {
  const latest = useRef(editor);
  useLayoutEffect(() => {
    latest.current = editor;
  });
  useEffect(() => install(plot.current!, () => latest.current), [plot]);
}
