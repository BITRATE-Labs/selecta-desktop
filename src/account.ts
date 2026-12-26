export type AccountIdentity = {
  id: string;
  analyticsId: string;
  name: string;
  handle: string | null;
};

export type Contact = {
  handle: string;
  name: string;
  status: "friend" | "incoming" | "outgoing" | "blocked";
  available: boolean;
};
export type Invitation = {
  id: string;
  handle: string;
  name: string;
  sent: number;
};
export type FriendsState = {
  me: AccountIdentity;
  contacts: Contact[];
  invites: Invitation[];
};
const service = "https://friends.selecta.basicbit.net/";
const listeners = new Set<() => void>();
let state: FriendsState | null = null;
let token = "";
let generation = 0;
let sequence = 0;
let applied = 0;
function publish(next: FriendsState | null) {
  state = next;
  for (const listener of listeners) listener();
}
export function accountIdentity() {
  return state?.me ?? null;
}
export function friendsSnapshot() {
  return state;
}
export function subscribeAccount(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
async function request<T>(
  path: string,
  body: Record<string, unknown>,
  auth = "",
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(service + path, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: "Bearer " + auth } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw Error("Can’t reach Friends. Check your connection and try again.");
  }
  if (response.status === 401 && auth && token === auth) reset();
  const value = await response.json().catch(() => null);
  if (!response.ok || !value)
    throw Error(value?.error || "Friends is temporarily unavailable.");
  return value;
}
function reset() {
  ++generation;
  token = "";
  publish(null);
}
export async function signOut() {
  const current = token;
  reset();
  if (current) await request("logout", {}, current);
}
export type DeviceLogin = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  interval: number;
  expires_in: number;
};
export function startLogin() {
  return request<DeviceLogin>("start", {});
}
export async function pollLogin(device_code: string, signal: AbortSignal) {
  const before = generation;
  const result = await request<{
    token?: string;
    pending?: "authorization_pending" | "slow_down";
  }>("poll", { device_code });
  if (!result.token) return result.pending;
  if (signal.aborted || before !== generation) {
    void request("logout", {}, result.token).catch(() => {});
    return;
  }
  const next = await request<FriendsState>("state", {}, result.token);
  if (signal.aborted || before !== generation) {
    void request("logout", {}, result.token).catch(() => {});
    return;
  }
  ++generation;
  token = result.token;
  publish(next);
}
export async function friendAction(
  path: string,
  body: Record<string, unknown> = {},
) {
  if (!token) throw Error("Sign in again.");
  const before = generation;
  const ticket = ++sequence;
  const next = await request<FriendsState & { code?: string }>(
    path,
    body,
    token,
  );
  if (before !== generation) throw Error("Your account changed.");
  if (next.me && ticket > applied) {
    applied = ticket;
    publish(next);
  }
  return next.code;
}
