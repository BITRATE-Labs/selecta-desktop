// The keys that menus, hints, Ctrl+K and the shortcuts list name.
export const mac = navigator.platform.startsWith("Mac");
const ctrl = mac ? "Cmd+" : "Ctrl+";
export const keys = {
  settings: ctrl + ",",
  search: ctrl + "K",
  findTrack: "F",
  help: "?",
};
/** For screen readers. */
export const ariaKeys = (keys?: string) =>
  keys?.replace("Ctrl", "Control").replace("Cmd", "Meta");
