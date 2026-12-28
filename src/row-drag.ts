import { edgeSpeed } from "./library-drop";

// A secondary press while the primary button is down arrives as a
// pointermove. Windows can then send contextmenu on release over a different
// row. Discard the tail of this gesture, never the next press or keyboard click.
function discardReleases(pointerId: number) {
  const guard = new AbortController();
  const options = { capture: true, signal: guard.signal };
  const done = () => guard.abort();
  function block(event: MouseEvent) {
    if (event.button !== 2 && event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  window.addEventListener("contextmenu", block, options);
  window.addEventListener("click", block, options);
  window.addEventListener("auxclick", block, options);
  window.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId === pointerId) window.setTimeout(done, 0);
    },
    options,
  );
  window.addEventListener("pointercancel", done, options);
  window.addEventListener("pointerdown", done, options);
  window.addEventListener("blur", done, options);
}

// Chromium's native drag loop owns wheel input and can lose a virtualized
// source row. Keep the pointer on the pane, and reuse the normal drop handlers.
export function startRowDrag(
  down: PointerEvent,
  pane: HTMLElement,
  begin: (data: DataTransfer) => HTMLCanvasElement | undefined,
  refused?: (under: Element) => void,
) {
  if (!down.isPrimary || down.button !== 0 || down.pointerType !== "mouse")
    return;
  down.preventDefault();
  (down.target as Element)
    .closest<HTMLElement>(".song,button")
    ?.focus({ preventScroll: true });
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let x = down.clientX,
    y = down.clientY,
    altKey = down.altKey,
    previous: Element | null = null;
  let data: DataTransfer | undefined, card: HTMLCanvasElement | undefined;
  let raf = 0,
    last = 0,
    carry = 0,
    pauseUntil = 0;
  const fire = (
    el: Element,
    type: string,
    relatedTarget: Element | null = null,
  ) =>
    !el.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        altKey,
        clientY: y,
        dataTransfer: data,
        relatedTarget,
      }),
    );
  function hover() {
    const el = document.elementFromPoint(x, y);
    if (previous && previous !== el) fire(previous, "dragleave", el);
    previous = el;
    const accepted = el && fire(el, "dragover");
    pane.style.cursor = accepted
      ? data?.dropEffect === "move"
        ? "move"
        : "copy"
      : "no-drop";
    return accepted ? el : null;
  }
  function tick(t: number) {
    if (!pane.isConnected) return finish();
    const area = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>(".songs,.sourceList");
    if (area && t >= pauseUntil) {
      const rect = area.getBoundingClientRect();
      const speed = edgeSpeed(y - rect.top, area.clientHeight);
      if (speed) {
        carry += (speed * Math.min(40, t - last)) / 1000;
        const delta = Math.trunc(carry);
        carry -= delta;
        if (delta) area.scrollTop += delta;
      } else carry = 0;
    }
    last = t;
    raf = requestAnimationFrame(tick);
  }
  function finish(drop = false) {
    controller.abort();
    cancelAnimationFrame(raf);
    if (!data) return;
    if (pane.hasPointerCapture(down.pointerId))
      pane.releasePointerCapture(down.pointerId);
    pane.style.removeProperty("cursor");
    card?.remove();
    if (drop && previous) fire(previous, "drop");
    else if (previous) fire(previous, "dragleave");
    window.dispatchEvent(new DragEvent("dragend", { dataTransfer: data }));
  }
  function cancelWithMouse(e: MouseEvent) {
    e.preventDefault();
    e.stopImmediatePropagation();
    discardReleases(down.pointerId);
    finish();
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== down.pointerId) return;
    if (e.buttons & 2) return cancelWithMouse(e);
    x = e.clientX;
    y = e.clientY;
    altKey = e.altKey;
    if (!data) {
      if (Math.hypot(x - down.clientX, y - down.clientY) < 5) return;
      if (!pane.isConnected || !(e.buttons & 1)) return finish();
      pane.setPointerCapture(e.pointerId);
      data = new DataTransfer();
      card = begin(data);
      if (card) {
        card.style.cssText =
          "position:fixed;pointer-events:none;left:0;top:0;z-index:2147483647";
        document.body.append(card);
      }
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
    if (card)
      card.style.transform = "translate(" + (x + 10) + "px," + (y + 10) + "px)";
    hover();
  }
  const cancel = () => finish();
  window.addEventListener("pointermove", move, options);
  window.addEventListener(
    "contextmenu",
    (e) => {
      if (e.button === 2 && data) cancelWithMouse(e);
    },
    options,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerId !== down.pointerId || e.button !== 0) return;
      x = e.clientX;
      y = e.clientY;
      altKey = e.altKey;
      const dropped = !!data && !!hover();
      const under = !dropped && data && document.elementFromPoint(x, y);
      finish(dropped);
      if (under) refused?.(under);
    },
    options,
  );
  window.addEventListener(
    "pointercancel",
    (e) => {
      if (e.pointerId === down.pointerId) cancel();
    },
    options,
  );
  window.addEventListener("blur", cancel, { signal: controller.signal });
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && data) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    },
    options,
  );
  window.addEventListener(
    "scroll",
    () => {
      if (data) hover();
    },
    options,
  );
  window.addEventListener(
    "wheel",
    (e) => {
      if (!data || e.ctrlKey) return;
      const area = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>(".songs,.sourceList");
      if (!area) return;
      e.preventDefault();
      pauseUntil = performance.now() + 250;
      const unit =
        e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? area.clientHeight : 1;
      area.scrollTop += (e.shiftKey ? 0 : e.deltaY) * unit;
      area.scrollLeft += (e.shiftKey ? e.deltaY : e.deltaX) * unit;
    },
    { ...options, passive: false },
  );
}
