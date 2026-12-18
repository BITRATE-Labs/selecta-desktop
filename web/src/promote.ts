// A listener the host accepted takes a deck in the same page, without a
// reload: the practice desk starts beside the listener, joins the room as
// the same person (the clock keeps their place and their new access), and
// the desktop UI replaces the listening view once the room has welcomed it.
import { capture, drop, invoke, proofs, sounds, start } from "./tauri";

export async function promote(
  handOver: () => Promise<string>,
  name: string,
  joined: () => void,
) {
  // The desk opens while the listener still plays; only the join is a gap.
  const ctx = await start();
  // web/check-room.mjs reads the desk and its output, as on practice.html.
  Object.assign(window, {
    selectaContext: ctx,
    selectaRead: invoke,
    selectaSounds: sounds,
    selectaRoomDrop: drop,
    selectaCapture: capture,
    selectaProofs: proofs,
  });
  const marks: Record<string, number> = { opened: Date.now() };
  Object.assign(window, { selectaHandOver: marks });
  const ticket = await handOver();
  marks.handed = Date.now();
  await invoke("request", {
    req: { cmd: "join", invite: ticket, name, attempt: Date.now() },
  });
  marks.admitted = Date.now();
  // The listening page's styles give way to the desktop UI's.
  document
    .querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
      'link[rel="stylesheet"], style',
    )
    .forEach((s) => (s.disabled = true));
  await import("./practice.css");
  joined();
  await import("../../src/main.tsx");
}
