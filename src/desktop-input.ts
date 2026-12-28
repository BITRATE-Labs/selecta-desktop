import { searchChord } from "./app/shortcut";

// WebView2 filters its native menu to editing commands. Protect the same
// boundary in the page, including on older hosts and before native attachment.
function editingText(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      ["text", "search", "password", "email", "url", "tel", "number"].includes(
        target.type,
      ))
  );
}

function textUnderPointer(event: MouseEvent) {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount)
    return false;
  const range = selection.getRangeAt(0);
  if (!(event.target instanceof Node) || !range.intersectsNode(event.target))
    return false;
  if (event.button !== 2) return true; // Keyboard menu
  return Array.from(range.getClientRects()).some(
    (r) =>
      event.clientX >= r.left &&
      event.clientX <= r.right &&
      event.clientY >= r.top &&
      event.clientY <= r.bottom,
  );
}

export function installDesktopInput() {
  document.addEventListener(
    "contextmenu",
    (event) => {
      if (!editingText(event.target) && !textUnderPointer(event))
        event.preventDefault();
    },
    true,
  );
  // Prevent accidental URL drags. Explicit drag handles and Explorer file
  // drops still go to the application.
  document.addEventListener(
    "dragstart",
    (event) => {
      const target = event.target;
      if (
        target instanceof HTMLImageElement &&
        !target.closest('[draggable="true"]')
      )
        event.preventDefault();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (!searchChord(e, true)) return;
    const dialog =
      e.target instanceof Element && e.target.closest("dialog[open]");
    if (!dialog) return;
    const search = dialog.querySelector<HTMLInputElement>(
      'input[type="search"]:enabled',
    );
    if (search) {
      e.preventDefault();
      search.focus();
      search.select();
    }
  });
}
