// What the DJs do, for DJ chat. The room sends no events for this: each desk
// compares snapshots it already receives, so nothing here goes on the wire.
import type { Deck, Person, Role, Room, RoomGroup } from "./desk-snapshot";
import { displayName } from "./room-identity.ts";

type Visit = NonNullable<RoomGroup["visits"]>[number];
export type Activity = {
  id: number;
  /** The newest chat message at the time. Messages carry no time of their own. */
  after: number;
  at: number;
  role?: Role;
  name: string;
  text: string;
  track?: string;
  deck?: number;
};
export type ActivityLog = {
  role: Role;
  /** When the room was created. It stays the same through reconnects. */
  room?: number;
  chat: number;
  visit?: Visit;
  people: Person[];
  /** DJs who left. Their role is never given to someone else. */
  gone: Person[];
  decks: Deck[];
  lines: Activity[];
};

export const activityLimit = 100;
export const visitVerbs = {
  created: "created the room",
  joined: "joined",
  left: "left",
};
// Trying several tracks on one deck leaves one line.
const browsing = 30_000;

function newVisits(visits: Visit[], last?: Visit) {
  if (!last) return visits;
  const at = visits.findLastIndex(
    (v) =>
      v.at_ms === last.at_ms && v.kind === last.kind && v.name === last.name,
  );
  return at < 0
    ? visits.filter((v) => v.at_ms > last.at_ms)
    : visits.slice(at + 1);
}

/** Call with every snapshot. The first one in a room only sets the baseline:
 * it lists the room's own history and nothing about the decks. */
export function readActivity(
  log: ActivityLog | undefined,
  r: Room | undefined,
  decks: Deck[],
  now: number,
): ActivityLog | undefined {
  const g = r?.group;
  if (!r || !g || g.ended) return;
  const me = g.people.find((p) => p.role === r.role);
  if (!r.online || !me?.live || !me.connected) return log;
  if (me.access === "listener") return;
  const visits = g.visits ?? [];
  const room = visits[0]?.at_ms;
  const prev = log?.role === r.role && log.room === room ? log : undefined;
  const people = prev?.people ?? [];
  const chat = g.chat?.at(-1)?.id ?? 0;
  let lines = prev?.lines ?? [];
  // Turning chat off clears it, and its numbers start again.
  if (prev && chat < prev.chat) lines = lines.map((l) => ({ ...l, after: 0 }));
  const add = (
    { role, name }: { role?: Role; name: string },
    text: string,
    more?: Pick<Activity, "track" | "deck">,
  ) => {
    const id = (lines.at(-1)?.id ?? 0) + 1;
    if (more)
      lines = lines.filter(
        (l) =>
          l.deck !== more.deck ||
          l.role !== role ||
          l.after !== chat ||
          now - l.at > browsing,
      );
    lines = [
      ...lines,
      {
        id,
        after: chat,
        at: now,
        role,
        name: (role && displayName({ role, name }, g.people)) || name || "A DJ",
        text,
        ...more,
      },
    ].slice(-activityLimit);
  };

  const known = (role: Role) => people.some((p) => p.role === role);
  const here = (p: Person) => g.people.some((q) => q.role === p.role);
  const left = people.filter((p) => !here(p) && p.access !== "listener");
  let gone = prev?.gone ?? [];
  if (left.length || gone.some(here))
    gone = [...left, ...gone.filter((p) => !here(p))].slice(0, activityLimit);
  for (const v of newVisits(visits, prev?.visit)) {
    if (v.listener) continue;
    // A visit has a name but no role. Two DJs can share a name, so give it
    // a role only when no one else could be meant.
    const once = visits.filter((w) => w.name === v.name).length === 1;
    const named = (
      v.kind === "left"
        ? left
        : g.people.filter((p) => once || (prev && !known(p.role)))
    ).filter((p) => p.name === v.name);
    add(named.length === 1 ? named[0] : { name: v.name }, visitVerbs[v.kind]);
  }
  for (const p of g.people) {
    const was = people.find((q) => q.role === p.role)?.access;
    if (!was || was === p.access) continue;
    if (was === "listener") add(p, "became a DJ");
    if (p.access === "owner") add(p, "became the owner");
  }
  const person = (role: Role | null) =>
    [...g.people, ...people].find((p) => p.role === role);
  const seen = decks.map((d, deck) => {
    const was = prev?.decks[deck];
    if (!was) return d;
    // A reconnect can replay older moves.
    if (d.rev < was.rev) return was;
    const who = person(d.owner);
    if (d.rev === was.rev) {
      // Joining claims empty decks by itself.
      if (who && d.length && d.owner !== was.owner) add(who, "took", { deck });
    } else if (!d.length) {
      // Empty for good, or still loading.
      if (/[^0]/.test(d.id)) return was;
      const by = person(was.owner);
      if (by && was.length) add(by, "ejected", { deck });
    } else {
      // The title can arrive one snapshot after the deck.
      const card = g.decks[deck];
      if (card?.id !== d.id) return was;
      const track = (!card.masked && card.title.trim()) || "a track";
      if (who) add(who, "loaded", { deck, track });
    }
    return d;
  });
  return {
    role: r.role,
    room,
    chat,
    visit: visits.at(-1),
    people: g.people,
    gone,
    decks: seen,
    lines,
  };
}
