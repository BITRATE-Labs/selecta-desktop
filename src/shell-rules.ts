// Pure rules for the title-bar update button and the B2B welcome. No imports,
// so Tests/shell.mjs can run them directly in Node.

export type UpdateView = {
  policy: string;
  pending: boolean;
  update: { build: { app: string } } | null;
};

// null renders nothing. A staged version restarts; a known one opens the dialog.
export function updateButton(s: UpdateView | undefined, restarting: boolean) {
  if (!s?.update) return null;
  const version = s.update.build.app;
  if (s.pending)
    return {
      label: restarting ? "Restarting…" : "Restart to update",
      version,
      restart: true,
      hint: "Close Selecta and open version " + version,
    };
  if (s.policy === "off") return null;
  return {
    label: "Update available",
    version,
    restart: false,
    hint: "See what’s new and choose when to download",
  };
}

// What a restart would stop, as one sentence. Empty means restart right away.
// A computer keeping time for others is asked by the existing close guard.
export function restartWarning(
  playing: boolean,
  recording: boolean,
  room: "solo" | "member" | "keeper",
) {
  if (room === "keeper") return "";
  const parts = [
    playing && "stops playback",
    recording && "ends the recording",
    room === "member" && "leaves the room",
  ].filter(Boolean);
  if (!parts.length) return "";
  const last = parts.pop();
  return (
    "Restarting now " +
    (parts.length ? parts.join(", ") + " and " : "") +
    last +
    "."
  );
}

export const nameLimit = 28;
// Control characters and bidirectional overrides can disguise a name in the room.
const hidden = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
export function djName(raw: string) {
  const clean = raw.replace(hidden, "").replace(/\s+/g, " ").trim();
  return Array.from(clean).slice(0, nameLimit).join("").trim();
}

// A listener's request to play. Answers only count while one is pending.
export type Ask = "idle" | "pending" | "accepted" | "declined";
export function askNext(
  s: Ask,
  e: "ask" | "accepted" | "declined" | "failed" | "left",
): Ask {
  if (e === "left") return "idle";
  if (e === "ask") return s === "idle" || s === "declined" ? "pending" : s;
  if (s !== "pending") return s;
  return e === "failed" ? "idle" : e;
}

// Reaction bubbles reuse a fixed set of nodes. A full set drops the reaction
// rather than growing the page during a set.
export const bubbleCap = 12;
export const bubbleLife = 2600;
export function claimSlot(ends: number[], now: number) {
  return ends.findIndex((end) => end <= now);
}
export const reactionKinds = {
  fire: "🔥",
  love: "❤️",
  hands: "🙌",
  wow: "😮",
} as const;
export type ReactionKind = keyof typeof reactionKinds;
