// The same-origin gateway authenticates creators. The short-lived response
// contains a reconnect credential and must stay out of links and storage.
export const hostedEnabled = import.meta.env?.VITE_SELECTA_HOSTED === "1";
const pending = new Map<unknown, AbortController>();
export const startingRoom = () => pending.size > 0;

export function cancelHosted(attempt: unknown) {
  pending.get(attempt)?.abort();
}

function checkStart(req: Record<string, unknown>) {
  if (!hostedEnabled) throw "Hosted rooms are unavailable.";
  if (req.bringTracks) throw "Start with empty decks in a hosted room.";
  if (startingRoom()) throw "Already starting a room.";
}

export async function startHosted(
  req: Record<string, unknown>,
  ask: (req: Record<string, unknown>) => Promise<unknown>,
  admitted: (attempt: unknown) => Promise<unknown>,
) {
  checkStart(req);
  const attempt = req.attempt ?? Date.now();
  const controller = new AbortController();
  pending.set(attempt, controller);
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch("/api/hosted/rooms", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
      headers: { "X-Selecta-Host": "1" },
    });
    if (response.status === 401 || response.status === 403)
      throw "Sign in with an account that can host rooms.";
    if (response.status === 409)
      throw "You already have a hosted room. Wait for it to close before starting another.";
    if (response.status === 429 || response.status === 503)
      throw "No room hosts are free. Try again in a minute.";
    if (!response.ok) throw new Error();
    const { invite } = await response.json();
    if (
      typeof invite !== "string" ||
      !/^promoted\/{3}[a-f0-9]{32}\/[a-f0-9]{32}\/$/.test(invite)
    )
      throw new Error();
    controller.signal.throwIfAborted();
    clearTimeout(timer);
    await ask({ ...req, cmd: "join", attempt, invite });
    return await admitted(attempt);
  } catch (error) {
    if (typeof error === "string") throw error;
    if (controller.signal.aborted) throw "Room start cancelled or timed out.";
    throw "Could not start a hosted room. Try again.";
  } finally {
    clearTimeout(timer);
    pending.delete(attempt);
  }
}
