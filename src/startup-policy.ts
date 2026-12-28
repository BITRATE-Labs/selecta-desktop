import type { Snapshot } from "./api";
import type { Listing } from "./room-preferences";
import { djName } from "./shell-rules.ts";

export type Preset = Omit<Listing, "splitDecks"> & {
  splitDecks?: boolean;
  version: 1;
  dj: string;
  autoApprove: boolean;
};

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
    splitDecks,
    autoApprove,
  } = value as Partial<Preset>;
  if (
    version !== 1 ||
    typeof name !== "string" ||
    !djName(name) ||
    typeof dj !== "string" ||
    !djName(dj) ||
    typeof listed !== "boolean" ||
    typeof requests !== "boolean" ||
    typeof reactions !== "boolean" ||
    typeof openControl !== "boolean" ||
    (splitDecks !== undefined && typeof splitDecks !== "boolean") ||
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
    ...(splitDecks !== undefined && { splitDecks }),
    autoApprove,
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
  | { action: "settings"; requests: boolean; reactions: boolean }
  | {
      action: "auto_approve" | "open_control" | "split_decks";
      enabled: boolean;
    }
  | { action: "listing" | "listener_code"; name: string };

// The network acknowledges management commands in a later roster. Never
// advertise a room on the strength of a successfully enqueued request.
export async function configureRoom(
  p: Preset,
  invite: string,
  read: () => Promise<Snapshot>,
  send: (change: Change, publish?: boolean) => Promise<void>,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 150)),
) {
  const inspect = async () => {
    const s = await read();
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
  };
  const matches = (x: Awaited<ReturnType<typeof inspect>>) =>
    x.requests === p.requests &&
    x.reactions === p.reactions &&
    x.open_control === p.openControl &&
    (x.split_decks != null) === !!p.splitDecks &&
    x.auto_approve === p.autoApprove;
  const privateRoom = async () => {
    const settings = await inspect();
    if (settings.listing !== null || settings.listed !== "Listener code off")
      throw Error("Check room visibility");
    return settings;
  };
  const initial = await privateRoom();
  if (initial.requests !== p.requests || initial.reactions !== p.reactions)
    await send({
      action: "settings",
      requests: p.requests,
      reactions: p.reactions,
    });
  if (initial.open_control !== p.openControl)
    await send({ action: "open_control", enabled: p.openControl });
  if ((initial.split_decks != null) !== !!p.splitDecks)
    await send({ action: "split_decks", enabled: !!p.splitDecks });
  if (initial.auto_approve !== p.autoApprove)
    await send({ action: "auto_approve", enabled: p.autoApprove });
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
