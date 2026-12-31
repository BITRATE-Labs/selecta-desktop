// The same person to a room's owner after a reload. It stays on this browser:
// the room module makes a different handle of it for each owner's rooms.
const name = "selecta-asker";
export function asker() {
  const fresh = crypto.getRandomValues(new Uint8Array(32));
  try {
    const saved = localStorage.getItem(name) ?? "";
    if (/^[0-9a-f]{64}$/.test(saved))
      return Uint8Array.from(saved.match(/../g)!, (b) => parseInt(b, 16));
    localStorage.setItem(
      name,
      Array.from(fresh, (b) => b.toString(16).padStart(2, "0")).join(""),
    );
  } catch {
    // Without storage they are someone new on each visit.
  }
  return fresh;
}
