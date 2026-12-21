// Public listener links never carry an admission code. A private DJ invitation
// stays in the fragment so it never enters a web request or a referrer.
export function djCode(raw: string) {
  const value = raw.toUpperCase().replace(/[\s-]/g, "");
  return /^[0-9A-HJKMNP-TV-Z]{20}$/.test(value)
    ? value.match(/.{4}/g)!.join("-")
    : undefined;
}
export function djInvite(hash: string) {
  return hash.startsWith("#join=") ? djCode(hash.slice(6)) : undefined;
}
export function djLink(code: string) {
  const value = djCode(code);
  return value ? "https://selecta.basicbit.net/app#join=" + value : undefined;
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
  return origin + "/#listen=" + id;
}

export function linkedRoom(hash: string) {
  return /^#listen=([a-f0-9]{64})$/.exec(hash)?.[1];
}

export function controlId(token: string) {
  // Map the same control on different layouts. Only a number crosses the wire.
  let n = 2166136261;
  for (let i = 0; i < token.length; i++)
    n = Math.imul(n ^ token.charCodeAt(i), 16777619);
  return n >>> 0 || 1;
}
