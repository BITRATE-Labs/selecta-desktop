import type { PickupPreferences } from "../../src/api";
// The command table (rows of ../PARITY.md) and the commands the page answers
// itself. Kept apart from tauri.ts so web/test can check them in Node.
export type Kind = "desk" | "page" | "later" | "never";
/** `| \`cmd\` | kind | reason |` rows of the command table in PARITY.md. */
export function readTable(markdown: string) {
  const rows = new Map<string, { kind: Kind; reason: string }>();
  for (const line of markdown.split("\n")) {
    const m = /^\| `(\w+)` \| (desk|page|later|never) \| (.*) \|\s*$/.exec(
      line,
    );
    if (m) rows.set(m[1], { kind: m[2] as Kind, reason: m[3].trim() });
  }
  return rows;
}

// A rustfmt block ends at its matching indentation. Read the outer arms
// only, including patterns wrapped onto several lines before a guard.
function deskCommands(source: string) {
  const names = new Set<string>();
  const block =
    /^([ \t]*)(?:let \w+ = )?match cmd \{[ \t]*\r?\n([\s\S]*?)^\1\}/gm;
  const arm =
    /^([ \t]*)\|?[ \t]*("[a-z_][a-z0-9_]*"(?:\s*\|\s*"[a-z_][a-z0-9_]*")*)\s*(?=if\b|=>)/gm;
  for (const [, , body] of source.matchAll(block)) {
    const indent = body.match(/^([ \t]+)\S/m)?.[1];
    for (const [, space, pattern] of body.matchAll(arm)) {
      if (space !== indent) continue;
      for (const [, name] of pattern.matchAll(/"([a-z_][a-z0-9_]*)"/g))
        names.add(name);
    }
  }
  return names;
}

export function desktopCommands(desk: string, main: string) {
  const names = deskCommands(desk);
  // main.rs: direct Tauri commands and the requests it answers itself.
  const handler = /generate_handler!\[([^\]]+)\]/.exec(main)![1];
  for (const n of handler.split(","))
    names.add(n.trim().replace("caption::", ""));
  names.delete("request");
  for (const m of main.matchAll(/req\["cmd"\] == "([a-z_]+)"/g))
    names.add(m[1]);
  for (const m of main.matchAll(/Some\("(qa_[a-z_]+)"\)/g)) names.add(m[1]);
  return names;
}

/** `| \`menu item\` | \`command\` |` rows: what each menu item leads to. */
export function readMenu(markdown: string) {
  const items = new Map<string, string>();
  for (const line of markdown.split("\n")) {
    const m = /^\| `([^`]+)` \| `(\w+)` \|\s*$/.exec(line);
    if (m) items.set(m[1], m[2]);
  }
  return items;
}

// The browser installs these handlers when the desk starts.
export const midi: {
  read?: () => PickupPreferences;
  options?: (
    settings: import("../../src/jog-tuning").JogChange,
  ) => Promise<void>;
  write?: (value: PickupPreferences) => Promise<void>;
  decks?: (
    edit: import("../../src/controller-decks").OrderChange,
  ) => Promise<void>;
} = {};
export const outputs: {
  refresh?: (choose: boolean) => Promise<void>;
  open?: (choice: import("../../src/api").Choice) => Promise<void>;
} = {};
export const music: {
  cover?: (id: string, size?: "list" | "deck") => Promise<string | null>;
  xml?: (request: Record<string, unknown>) => Promise<unknown>;
  import?: (o: { nested?: boolean }) => Promise<unknown>;
  cancel?: () => void;
} = {};

type VideoRequest = (request: Record<string, unknown>) => Promise<unknown>;
export const video: {
  edit?: VideoRequest;
  stream?: VideoRequest;
  checkProfile?: () => Promise<void>;
} = {};
export const profiles: {
  run?: (request: Record<string, unknown>) => Promise<unknown>;
} = {};

// Each has a `page` row in PARITY.md.
export const page: Record<string, (args: Record<string, unknown>) => unknown> =
  {
    profiles: (args) => profiles.run!(args.req as Record<string, unknown>),
    stage: () => ({
      url: new URL("/browser-stage/", location.href).href,
      clients: 0,
    }),
    visuals: (args) => {
      const request = args.req as Record<string, unknown>;
      if (request.action === "listener_link")
        throw Error("The listener link belongs to this tab’s live output.");
      return video.edit!(request);
    },
    broadcast: (args) => video.stream!(args.req as Record<string, unknown>),
    audio_devices: (args) =>
      outputs.refresh!((args.req as { choose?: boolean }).choose === true),
    audio: (args) =>
      outputs.open!(
        (args.req as { choice: import("../../src/api").Choice }).choice,
      ),
    midi: () => ({ pickup: midi.read!() }),
    midi_options: (args) =>
      midi.options!(
        (args.req as { settings: import("../../src/jog-tuning").JogChange })
          .settings,
      ),
    midi_pickup: (args) => midi.write!(args.req as PickupPreferences),
    midi_decks: (args) =>
      midi.decks!(args.req as import("../../src/controller-decks").OrderChange),
    // A folder picked (or its files, where the browser can't remember a
    // folder), read here, never uploaded.
    import: (args) => music.import!(args.req as { nested?: boolean }),
    cancel_import: () => void music.cancel?.(),
    cover: (args) => {
      const { id, size } = args.req as { id: string; size?: string };
      return music.cover!(id, size === "list" ? "list" : "deck");
    },
    xml: (args) => music.xml!(args.req as Record<string, unknown>),
    log: (args) => {
      const req = args.req as { action?: string; text?: string };
      if (req.action === "crashed") return false;
      if (req.text) console.info("selecta:", req.text);
      return null;
    },
    display: () => ({
      scale: devicePixelRatio,
      text: null,
      width: Math.round(innerWidth * devicePixelRatio),
      height: Math.round(innerHeight * devicePixelRatio),
    }),
    privacy_page: () =>
      void window.open(
        "https://github.com/BITRATE-Labs/selecta-desktop/blob/main/docs/Privacy.md",
        "_blank",
        "noopener",
      ),
    repository_page: () =>
      void window.open(
        "https://github.com/BITRATE-Labs/selecta-desktop",
        "_blank",
        "noopener,noreferrer",
      ),
    // A tab has no window to drag, maximize or close. Its buttons are hidden.
    caption: (args) => {
      if (args.action === "maximized" || args.action === "minimized")
        return false;
      return null;
    },
  };
