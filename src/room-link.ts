// Public listener links never carry an admission code. A private DJ invitation
// stays in the fragment so it never enters a web request or a referrer.
export function djCode(raw: string) {
  const value = raw.toUpperCase().replace(/[\s-]/g, "");
  return /^[0-9A-HJKMNP-TV-Z]{20}$/.test(value)
    ? value.match(/.{4}/g)!.join("-")
    : undefined;
}
export function djInvite(hash: string) {
  if (hash.startsWith("#join=")) return djCode(hash.slice(6));
  return /^#[a-z0-9]{20}$/i.test(hash) ? djCode(hash.slice(1)) : undefined;
}
export function deskInvite(hash: string) {
  const short = /^#(?:(?:join|open)=)?([A-Za-z0-9]{6})$/.exec(hash);
  return short ? short[1].toUpperCase() : djInvite(hash);
}
export const surfaces = {
  watch: "",
  compact: "d/",
  listen: "l/",
  join: "j/",
} as const;
export type RoomSurface = keyof typeof surfaces;
export const roomOrigin = "https://selecta.basicbit.net";
export function roomLink(
  id: string,
  origin = roomOrigin,
  view: RoomSurface = "watch",
) {
  const short = publicCode(id);
  if (!short) throw Error("Invalid room");
  return origin + "/" + surfaces[view] + short;
}
// Only a short listener code can travel as a path. Private invitations
// remain fragments and are never inferred from another URL segment.
export function roomPath(path: string) {
  const match = /^\/([dlj]\/)?([a-z0-9]{6})\/?$/i.exec(path);
  if (!match) return;
  const prefix = match[1]?.toLowerCase() ?? "";
  const view = (Object.keys(surfaces) as RoomSurface[]).find(
    (k) => surfaces[k] === prefix,
  );
  if (view) return { view, code: match[2].toUpperCase() };
}
export function deskTarget(path: string, hash: string) {
  const room = roomPath(path);
  if (room) {
    if (room.view === "watch") return "/app#join=" + room.code;
    if (room.view === "join") return "/app#open=" + room.code;
    return;
  }
  const linked = linkedRoom(hash);
  const previous =
    deskInvite(hash) ?? (linked?.length === 64 ? publicCode(linked) : linked);
  if (previous) return "/app#join=" + previous;
}
/** The same room for the installed Selecta. A private DJ invitation stays one
 * and goes from the page to the app without a request. */
export function appInvite(path: string, hash: string) {
  const code =
    roomPath(path)?.code ?? deskTarget(path, hash)?.slice("/app#join=".length);
  return code && desktopInvite(code);
}
export function pastedCode(text: string) {
  text = text.replaceAll("`", "");
  const value = text.trim();
  if (!value.startsWith("https://selecta.basicbit.net/")) return text;
  try {
    const { hash, pathname } = new URL(value);
    return (
      roomPath(pathname)?.code ?? deskInvite(hash) ?? linkedRoom(hash) ?? text
    );
  } catch {
    return text;
  }
}
export function desktopInvite(raw: string) {
  const code = deskInvite("#join=" + raw);
  return code ? "selecta://join/" + code : undefined;
}
export function djLink(code: string) {
  const value = djCode(code);
  return value
    ? "https://selecta.basicbit.net/#" + value.replaceAll("-", "")
    : undefined;
}
export function publicCode(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) return undefined;
  return (parseInt(id.slice(0, 10), 16) % 36 ** 6)
    .toString(36)
    .toUpperCase()
    .padStart(6, "0");
}
export function findPublic<T extends { room: string }>(
  rooms: T[],
  text: string,
) {
  const matches = rooms.filter(
    (r) => publicCode(r.room) === text.trim().toUpperCase(),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export function listenerLink(
  id: string,
  origin = "https://selecta.basicbit.net",
) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("Invalid public room");
  return origin + "/#listen=" + publicCode(id);
}

export function linkedRoom(hash: string) {
  if (/^#listen=[a-z0-9]{6}$/i.test(hash)) return hash.slice(8).toUpperCase();
  return /^#listen=([a-f0-9]{64})$/.exec(hash)?.[1];
}
export function resolvePublic<T extends { room: string }>(
  rooms: T[],
  target?: string,
) {
  if (!target) return;
  return target.length === 6
    ? findPublic(rooms, target)
    : rooms.find((r) => r.room === target);
}

export function controlId(token: string) {
  // Map the same control on different layouts. Only a number crosses the wire.
  let n = 2166136261;
  for (let i = 0; i < token.length; i++)
    n = Math.imul(n ^ token.charCodeAt(i), 16777619);
  return n >>> 0 || 1;
}
