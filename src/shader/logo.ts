// Which way the logo faces. It stands in one place and turns once round with
// the music's volume, through every scene and change. src/shader/chrome.ts
// draws it. No browser APIs: Tests/shader-logo.mjs runs it directly.

/** Its angle in radians, and its size. */
export type Pose = { yaw: number; size: number };

/** One turn, and the part of it that stands still facing the room: seconds of
 * `turned`, which is about as long as real ones in loud music. */
export const TURN = 30,
  HOLD = 1.5;

/** Slow past the front, quicker past the back, where a name cannot be read. */
export function yawAt(turned: number) {
  const x = Math.max(0, ((turned % TURN) - HOLD) / (TURN - HOLD));
  return 2 * Math.PI * x * x * x * (x * (6 * x - 15) + 10);
}
