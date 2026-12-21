export type Listing = {
  name: string;
  listed: boolean;
  requests: boolean;
  reactions: boolean;
  openControl: boolean;
};
const key = "selecta-room-defaults";
const defaults: Listing = {
  name: "",
  listed: false,
  requests: true,
  reactions: true,
  openControl: true,
};
export function roomDefaults(): Listing {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "{}");
    const result = {
      ...defaults,
      name: (typeof data?.name === "string"
        ? data.name
        : (localStorage.getItem("selecta-last-room-title") ?? "")
      ).slice(0, 40),
    };
    for (const k of ["listed", "requests", "reactions", "openControl"] as const)
      if (typeof data?.[k] === "boolean") result[k] = data[k];
    return result;
  } catch {
    return { ...defaults };
  }
}
export function rememberRoom(change: Partial<Listing>) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...roomDefaults(), ...change }));
  } catch {
    /* Storage is optional. */
  }
}
