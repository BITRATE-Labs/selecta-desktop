import type { RoomTheme } from "./room-colors";
import type { Snapshot } from "./api";
import type { Listing } from "./room-preferences";
import {
  deckLimits,
  validAllocation,
  type DeckLimits,
} from "./room-deck-policy.ts";
import { djName } from "./shell-rules.ts";

export type Preset = Omit<Listing, "splitDecks"> & {
  splitDecks?: boolean;
  version: 1;
  dj: string;
  autoApprove: boolean;
};

function hasName(name: unknown): name is string {
  return typeof name === "string" && !!djName(name);
}
function optionalToggle(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function invitationOptions({
  askLibrary,
  allowCursors,
  offerTheme,
  splitDecks,
  defaultDecks,
  maxDecks,
}: Partial<Preset>) {
  if (
    !optionalToggle(askLibrary) ||
    !optionalToggle(allowCursors) ||
    !optionalToggle(offerTheme) ||
    !validAllocation({ defaultDecks, maxDecks }) ||
    !optionalToggle(splitDecks)
  )
    return null;
  return {
    ...(offerTheme !== undefined && { offerTheme }),
    ...(askLibrary !== undefined && { askLibrary }),
    ...(allowCursors !== undefined && { allowCursors }),
    ...(splitDecks !== undefined && { splitDecks }),
    ...(defaultDecks !== undefined && { defaultDecks, maxDecks }),
  };
}

export function readPreset(value: unknown): Preset | null {
  if (!value || typeof value !== "object") return null;
  const {
    version,
    name,
    dj,
    listed,
    requests,
    reactions,
    openControl,
    autoApprove,
  } = value as Partial<Preset>;
  const options = invitationOptions(value);
  if (
    version !== 1 ||
    !hasName(name) ||
    !hasName(dj) ||
    typeof listed !== "boolean" ||
    typeof requests !== "boolean" ||
    typeof reactions !== "boolean" ||
    typeof openControl !== "boolean" ||
    !options ||
    typeof autoApprove !== "boolean" ||
    (autoApprove && !requests)
  )
    return null;
  return {
    version,
    name: djName(name),
    dj: djName(dj),
    listed,
    requests,
    reactions,
    openControl,
    autoApprove,
    ...options,
  };
}

export function idleDesk(s: Snapshot) {
  const local = s.audio.local;
  return (
    !s.record &&
    !s.review &&
    !s.checking?.some(Boolean) &&
    !s.copying?.some(Boolean) &&
    !s.view.board.decks.some((d) => d.length || d.playing) &&
    !s.plan?.decks.some((d) => d.length || d.playing) &&
    !local.mic &&
    !local.input.some((v) => v === 1)
  );
}

type Change =
  | { action: "split_decks"; enabled: boolean; deck_limits?: DeckLimits }
  | { action: "theme"; theme: RoomTheme | null }
  | { action: "settings"; requests: boolean; reactions: boolean }
  | {
      action: "auto_approve" | "open_control" | "ask_library" | "cursors";
      enabled: boolean;
    }
  | { action: "listing" | "listener_code"; name: string };

type Send = (change: Change, publish?: boolean) => Promise<void>;

function ownerSettings(s: Snapshot, invite: string) {
  const room = s.room;
  if (
    !invite ||
    !idleDesk(s) ||
    !room?.online ||
    room.invite !== invite ||
    !room.group?.people.some(
      (person) =>
        person.role === room.role &&
        person.access === "owner" &&
        person.connected &&
        person.live,
    )
  )
    throw Error("Room changed");
  const settings = room.group.settings;
  if (!settings) throw Error("Room permissions unavailable");
  return settings;
}

// Compare the actual palette. A retry can follow an acknowledged but outdated offer.
function paletteId(theme?: RoomTheme | null) {
  return theme
    ? JSON.stringify([theme.light, theme.colors, theme.decks, theme.vocal])
    : "";
}

function sendDeckLimits(p: Preset, send: Send) {
  return send({
    action: "split_decks",
    enabled: !!p.splitDecks,
    ...(p.splitDecks &&
      p.defaultDecks !== undefined && { deck_limits: deckLimits(p) }),
  });
}
async function sendOptions(
  initial: ReturnType<typeof ownerSettings>,
  p: Preset,
  theme: RoomTheme | null,
  send: Send,
) {
  if (initial.requests !== p.requests || initial.reactions !== p.reactions)
    await send({
      action: "settings",
      requests: p.requests,
      reactions: p.reactions,
    });
  if (initial.open_control !== p.openControl)
    await send({ action: "open_control", enabled: p.openControl });
  if ((initial.cursors ?? true) !== (p.allowCursors ?? true)) {
    if (initial.cursors == null)
      throw Error("This room version can’t turn off cursors for everyone.");
    await send({ action: "cursors", enabled: p.allowCursors ?? true });
  }
  if (!splitMatches(initial, p)) await sendDeckLimits(p, send);
  if (!!initial.ask_library !== !!p.askLibrary) {
    if (initial.ask_library == null)
      throw Error("Room sharing prompt unavailable");
    await send({ action: "ask_library", enabled: !!p.askLibrary });
  }
  if (paletteId(initial.theme) !== paletteId(theme)) {
    if (initial.theme === undefined) throw Error("Room theme unavailable");
    await send({ action: "theme", theme });
  }
  if (initial.auto_approve !== p.autoApprove)
    await send({ action: "auto_approve", enabled: p.autoApprove });
}

function splitMatches(settings: ReturnType<typeof ownerSettings>, p: Preset) {
  if (!p.splitDecks) return settings.split_decks == null;
  return (
    settings.split_decks != null &&
    (p.defaultDecks === undefined ||
      (settings.deck_limits?.default === p.defaultDecks &&
        settings.deck_limits.max === p.maxDecks))
  );
}

// The network acknowledges management commands in a later roster. Never
// advertise a room on the strength of a successfully enqueued request.
export async function configureRoom(
  p: Preset,
  invite: string,
  read: () => Promise<Snapshot>,
  send: Send,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 150)),
  theme: RoomTheme | null = null,
) {
  if (!!p.offerTheme !== !!theme) throw Error("Room theme unavailable");
  const inspect = async () => {
    return ownerSettings(await read(), invite);
  };
  const matches = (x: Awaited<ReturnType<typeof inspect>>) =>
    x.requests === p.requests &&
    x.reactions === p.reactions &&
    x.open_control === p.openControl &&
    (x.cursors ?? true) === (p.allowCursors ?? true) &&
    splitMatches(x, p) &&
    !!x.ask_library === !!p.askLibrary &&
    paletteId(x.theme) === paletteId(theme) &&
    x.auto_approve === p.autoApprove;
  const privateRoom = async () => {
    const settings = await inspect();
    if (settings.listing !== null || settings.listed !== "Listener code off")
      throw Error("Check room visibility");
    return settings;
  };
  const initial = await privateRoom();
  await sendOptions(initial, p, theme, send);
  for (let i = 0; !matches(await privateRoom()); i++) {
    if (i >= 40) throw Error("Room permissions unconfirmed");
    await pause();
  }
  await send(
    { action: p.listed ? "listing" : "listener_code", name: p.name },
    true,
  );
  for (let i = 0; i < 80; i++) {
    const x = await inspect();
    if (!matches(x)) throw Error("Room permissions changed");
    if (
      p.listed
        ? x.listing === p.name && x.listed === "Listed"
        : x.listing === null && x.listed === "Listener code active"
    )
      return;
    await pause();
  }
  throw Error("Check room visibility");
}
