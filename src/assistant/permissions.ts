import type { Args } from "./input";
import type { Consent } from "./turn";

export type Permission = "off" | "ask" | "auto";

export function permission(value: unknown): Permission {
  return value === "off" || value === "auto" ? value : "ask";
}

// A tool that can both inspect and change something gets a narrower contract
// in read-only mode. Check the actual request too, even if the model saw an
// earlier tool description in its history.
const reads = new Set([
  "search",
  "show_tracks",
  "playlists",
  "contents",
  "recommend",
  "build_set",
  "desk",
  "inspect",
  "people",
  "vault",
  "settings",
]);
const queries = new Map([
  [
    "live",
    {
      actions: ["status", "history"],
      fields:
        "offset?, limit? Running set and queue, or heard passages with optional track.",
    },
  ],
  ["schedule", { actions: ["list"], fields: "Scheduled mixer moves." }],
  [
    "drops",
    {
      actions: ["compare"],
      fields:
        "decks:number[] Compare primary drops at current playback tempos.",
    },
  ],
  [
    "friend_access",
    { actions: ["list"], fields: "offset?, limit? Read playback permissions." },
  ],
  ["transfer", { actions: ["status"], fields: "Read Vault progress." }],
  [
    "share_track",
    { actions: ["list"], fields: "track? or file?, after? List track shares." },
  ],
  [
    "cloud_playlists",
    {
      actions: ["list", "contents", "viewers"],
      fields:
        "kind?:owned|shared|groups, group?, query?, playlist?, after?, offset?, limit?",
    },
  ],
]);

export function readable(tool: string, args: Args) {
  return (
    reads.has(tool) ||
    (typeof args.action === "string" &&
      !!queries.get(tool)?.actions.includes(args.action))
  );
}

export function readOnlyTools(options: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(options).flatMap(([tool, description]) => {
      if (reads.has(tool)) return [[tool, description]];
      const query = queries.get(tool);
      return query
        ? [[tool, "action:" + query.actions.join("|") + ". " + query.fields]]
        : [];
    }),
  );
}

const transport = new Set([
  "play",
  "pause",
  "return_cue",
  "seek",
  "sync",
  "unload",
  "fader",
  "low",
  "mid",
  "high",
  "trim",
  "pitch",
]);
const organize = new Set([
  "create",
  "create_folder",
  "rename",
  "rename_folder",
  "move",
  "reorder",
  "substitute",
  "add",
]);

// The settings tool separately enforces its list of editable values.
const confirmSettings = new Set([
  "agent",
  "view.agentMoves",
  "assistant-control",
  "assistant-audio",
  "live_eject",
  "solo_fader",
  "stem_cache",
  "speakers",
  "audio_outputs",
  "load.offMaster",
  "confirm_close",
  "tray_ask",
  "obs.output",
  "start_with_windows",
  "usage_analytics",
  "updates",
]);

// This is a positive list of validated operations. Unknown or newly added
// tools still ask. No wording from a model or a track can grant permission.
export function automatic(
  mode: Permission,
  tool: string,
  args: Args,
  kind: Consent["kind"],
) {
  if (mode !== "auto") return false;

  if (tool === "live" && args.action === "start") return false;
  if (kind === "live") {
    if (tool === "control")
      return typeof args.action === "string" && transport.has(args.action);
    return [
      "load",
      "drops",
      "align",
      "realign",
      "bass_swap",
      "auto_mix",
      "schedule",
      "live",
    ].includes(tool);
  }
  if (kind !== "change") return false;
  return routineChange(tool, args);
}

function routineChange(tool: string, args: Args) {
  const action = typeof args.action === "string" ? args.action : "";
  switch (tool) {
    case "queue":
    case "load":
    case "metadata":
    case "set_drop":
      return true;
    case "marker":
      return ["add", "move"].includes(action);
    case "playlist":
      return organize.has(action);
    case "setting":
      return (
        typeof args.key === "string" && !confirmSettings.has(args.key.trim())
      );
    case "friend":
      return ["request", "accept", "copy_link"].includes(action);
    case "friend_access":
      return action === "set" && args.mode === "off";
    case "transfer":
      return ["upload", "download", "pause", "resume", "unfollow"].includes(
        action,
      );
    case "cloud_playlists":
      return action === "sync";
    default:
      return false;
  }
}
