import type { Snapshot, Side } from "./desk-snapshot";
import { allocationSize } from "./room-deck-policy.ts";
import { customPositions, numberedSlots } from "./deck-order.ts";

type Request =
  | { cmd: "manage"; change: { action: "request_decks"; preferred: Side[] } }
  | { cmd: "midi_decks"; action: "room"; slots: Side[] | null };

export function assignedDecks(s: Snapshot) {
  return !s.review && !s.room?.group?.ended
    ? s.room?.group?.settings?.split_decks?.[s.room.role]
    : undefined;
}

// Use the stable channel map, never the momentary jog layer. Changing
// Deck Select during a mix must not move a control under the pointer.
export function orderedChannels(
  s: Snapshot,
  shown: Side[],
  mode = "numbered",
  slots = numberedSlots,
) {
  if (mode === "custom") return customPositions(shown, slots);
  if (mode !== "controller" || s.review) return shown;
  const midi = s.midi_channels;
  const mine = assignedDecks(s);
  const preferred = midi?.custom ? midi.preferred : (mine ?? midi?.preferred);
  return [...new Set([...(preferred ?? []), ...shown])].filter((i) =>
    shown.includes(i),
  );
}
export function otherDecks(s?: Snapshot | null) {
  const room = s?.room;
  if (!s || s.review || !room || !room.group || room.group.ended) return 0;
  const mine = assignedDecks(s);
  if (mine && !mine.length) return 0;
  const controlled = s.midi_channels?.custom
    ? s.midi_channels.preferred
    : s.midi_channels?.room;
  return s.view.board.decks.reduce((mask, d, i) => {
    const other =
      !!d.owner && d.owner !== room.role && !mine?.includes(i as Side);
    return other && !controlled?.includes(i as Side) ? mask | (1 << i) : mask;
  }, 0);
}

// Wait through connection and role changes. Once a room ends we can
// release its temporary mapping, just as we do when playing alone.
function waitingForRole({ room }: Snapshot) {
  const group = room?.group;
  if (!room || group?.ended) return false;
  if (room.role !== "solo" && (!room.online || !group)) return true;
  if (!group) return false;
  return !group.people.some(
    (p) =>
      p.role === room.role && p.connected && p.live && p.access !== "listener",
  );
}

function availableDeck(
  { room, view }: Snapshot,
  used: readonly (Side | undefined)[],
) {
  return view.board.decks.some(
    (deck, i) =>
      !used.includes(i as Side) &&
      !deck.offered &&
      (deck.owner === room?.role || (!deck.owner && !deck.length)),
  );
}

function mapController(
  channels: Snapshot["midi_channels"],
  mine: Side[] | undefined,
  preferred: Side[],
): Request | undefined {
  if (!channels || channels.custom) return;
  // With too few available channels an automatic rebind could send two
  // physical faders to one live deck. Leave the local assignment in place.
  const slots =
    mine && mine.length >= preferred.length
      ? mine.slice(0, preferred.length)
      : null;
  if ((slots ?? []).join(",") !== (channels.room ?? []).join(",")) {
    return { cmd: "midi_decks", action: "room", slots };
  }
}

function requestSlots(
  s: Snapshot,
  choice: string,
  hardware: Side[],
  mine: Side[] | undefined,
): Request | undefined {
  const group = s.room?.group;
  if (!group || group.ended) return;
  const split = group.settings?.split_decks;
  if (!split) return;
  const count = allocationSize(
    group.settings?.deck_limits,
    choice,
    hardware.length,
  );
  if (
    mine &&
    (mine.length >= count || !availableDeck(s, Object.values(split).flat()))
  )
    return;
  const preferred = Array.from(new Set<Side>([...hardware, 0, 1, 2, 3])).slice(
    0,
    count,
  );
  return { cmd: "manage", change: { action: "request_decks", preferred } };
}

// The clock offers places. Each computer decides how to map its own hardware.
// Never send the controller's name, port or saved bindings to other DJs.
export function roomDeckRequest(
  s: Snapshot,
  choice = "room",
): Request | undefined {
  if (s.review || s.controller_aside || waitingForRole(s)) return;

  const channels = s.midi_channels;
  const mine = assignedDecks(s);
  const hardware: Side[] = channels?.preferred ?? [0, 1];

  return (
    requestSlots(s, choice, hardware, mine) ??
    mapController(channels, mine, hardware)
  );
}

export function roomDeckSync(
  send: (
    cmd: Request["cmd"],
    args: Record<string, unknown>,
  ) => Promise<unknown>,
  report: (e: unknown) => void,
  readPreference: () => string = () => "room",
) {
  let current: string | undefined;
  let choice = "room";
  let pending = false,
    prior = "",
    retry = 0;

  function observeJoin(s: Snapshot) {
    const room = s.room;

    if (!room) {
      current = undefined;
      return;
    }
    const { group } = room;
    if (!group) return;
    // Changes to the saved preference take effect next time. Existing DJs
    // stay on the decks they were assigned, including during reconnect.

    if (group.ended || !group.settings?.split_decks) {
      current = undefined;
      return;
    }
    if (s.review || waitingForRole(s)) return;
    const id = room.role + "/" + room.invite;
    if (id === current) return;
    current = id;
    const pref = readPreference();

    const limits = group.settings.deck_limits;
    choice = pref === "room" && limits ? String(limits.default) : pref;
    prior = "";
  }

  return (s: Snapshot, now: number) => {
    // Track the session boundary even if the last send has not resolved.
    observeJoin(s);
    if (pending) return;
    const next = roomDeckRequest(s, choice);
    if (!next) {
      prior = "";
      return;
    }
    const key = JSON.stringify([s.room?.role, next]);
    if (key === prior && now < retry) return;
    prior = key;
    retry = now + 5000;
    pending = true;
    const { cmd, ...args } = next;
    void send(cmd, args)
      .catch(report)
      .finally(() => {
        pending = false;
      });
  };
}
