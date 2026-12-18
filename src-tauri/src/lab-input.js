// Only embedded in an explicitly launched --lab rehearsal. Real input may
// land on the window while the lab simulates its own mouse, keys and MIDI.
((allowFileDrops, allowReplayDrag) => {
  const counts = Object.create(null);
  const block = (event) => {
    if (!event.isTrusted) return;
    // The file-drop exercise accepts trusted WebView drag events. Rust
    // additionally requires every selected file to belong to its fixture.
    if (allowFileDrops && (event.type === "dragover" || event.type === "drop") &&
        event.dataTransfer?.types.includes("Files")) return;
    if (allowReplayDrag &&
        event.target instanceof HTMLInputElement &&
        event.target.dataset.id === "replay-slider" &&
        /^(pointer|mouse)(down|move|up)$|^key(down|up)$/.test(event.type)) return;
    if (event.type !== "pointermove" && event.type !== "mousemove")
      counts[event.type] = (counts[event.type] || 0) + 1;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  };
  for (const name of [
    "pointerdown",
    "pointerup",
    "pointermove",
    "mousedown",
    "mouseup",
    "mousemove",
    "contextmenu",
    "dblclick",
    "auxclick",
    "keydown",
    "keyup",
    "dragstart",
    "dragover",
    "drop",
    "wheel",
    "touchstart",
    "touchmove",
    "touchend",
    "beforeinput",
    "paste",
    "cut",
  ])
    window.addEventListener(name, block, { capture: true, passive: false });
  // A programmatic label click may also activate a native control. Browser
  // generated mouse and pen clicks carry a positive detail.
  window.addEventListener(
    "click",
    (event) => {
      if (event.detail > 0) block(event);
    },
    true,
  );
  Object.defineProperty(window, "labInput", { get: () => ({ ...counts }) });
})
