// Admission may land just before the preview closes. Keep the same token
// through admission so a late cancellation cannot disconnect a newer room.
let lastAttempt = 0;

// A link can open a room without an explicit play gesture. Preserve mute
// and any quieter listening level. The preview slider can still raise it.
export function initialRoomVolume(speakers: number) {
  return Number.isFinite(speakers) ? Math.max(0, Math.min(0.5, speakers)) : 0;
}

export function guestPreview(
  resolve: () => Promise<string>,
  send: (cmd: string, args: Record<string, unknown>) => Promise<void>,
) {
  let attempt = 0;
  let closed = false;
  async function leave() {
    if (!attempt) return;
    await send("cancel_room", { attempt, preview: true });
    attempt = 0;
  }
  return {
    async enter(name: string, volume: () => number) {
      const invite = await resolve();
      if (closed) return;
      await leave();
      if (closed) return;
      await send("speakers", { value: volume() });
      if (closed) return;
      attempt = lastAttempt = Math.max(lastAttempt + 1, Date.now());
      await send("join", {
        invite,
        name,
        attempt,
        profile: null,
        preview: true,
      });
      if (!closed) return invite;
    },
    async cancel() {
      closed = true;
      try {
        await leave();
      } catch (error) {
        closed = false;
        throw error;
      }
    },
  };
}
