import { combo, hit, type CommandId } from "./keyboard-bindings";
import { ShortcutPress, type Activate } from "./shortcut-hold";
import {
  consumeNavigation,
  getKeymap,
  onPickingChange,
  picking,
} from "./shortcuts";
import { subscribeSettings } from "./settings-store";

/** Shared, trusted local input for actions with hold and toggle modes.
 * Native chat can still use its one allowed Windows key in the background. */
export function listenForActivation(
  id: CommandId,
  ready: () => boolean,
  activate: Activate,
) {
  const press = new ShortcutPress();
  const cancel = () => press.cancel();
  function down(e: KeyboardEvent | MouseEvent) {
    if (!e.isTrusted || e.defaultPrevented || picking() || !ready()) return;
    const b = hit(getKeymap(), combo(e));
    if (b?.id !== id) return;
    if (
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable ||
        e.target.matches(
          "input:not([type=range]):not([type=checkbox]),select,textarea",
        ))
    )
      return;
    e.preventDefault();
    if ("button" in e) consumeNavigation(e);
    e.stopPropagation();
    if (!("repeat" in e && e.repeat))
      press.down(b, activate, "code" in e ? e.code : undefined);
  }
  function up(e: KeyboardEvent | MouseEvent) {
    if (press.up(e)) e.preventDefault();
  }
  function visibility() {
    if (document.hidden) cancel();
  }
  window.addEventListener("keydown", down, true);
  window.addEventListener("mousedown", down, true);
  window.addEventListener("keyup", up, true);
  window.addEventListener("mouseup", up, true);
  window.addEventListener("blur", cancel);
  window.addEventListener("pagehide", cancel);
  document.addEventListener?.("visibilitychange", visibility);
  const stopCapture = onPickingChange(cancel);
  let b = getKeymap().byId[id];
  const stopSettings = subscribeSettings(() => {
    const map = getKeymap();
    const next = map.byId[id];
    if (
      next.key !== b.key ||
      next.style !== b.style ||
      hit(map, next.key) !== next
    )
      cancel();
    b = next;
  });
  function dispose() {
    cancel();
    stopCapture();
    stopSettings();
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("mousedown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("mouseup", up, true);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("pagehide", cancel);
    document.removeEventListener?.("visibilitychange", visibility);
  }
  return { dispose, cancel };
}
