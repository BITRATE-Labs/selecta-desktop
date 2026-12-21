// Only the public directory identifier travels in a shared link.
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
