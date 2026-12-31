// Who is on stage, from what the room already shows every DJ.
import type { Person, Snapshot } from "./desk-snapshot";
import type { StageDj } from "./dj-tile";
import { isHex } from "./color-value.ts";
import { djColor, savedColor } from "./room-identity.ts";
import { profileOf } from "./dj-profiles.ts";
import type { VrdexProfile } from "./vrdex-data";

export const logoRef = (p?: VrdexProfile | null) =>
  p ? p.slug + "/" + p.id : undefined;

type Shown = Pick<Person, "name" | "live" | "contact"> & {
  role: string;
  access: string;
  color?: Person["color"] | null;
  profile?: VrdexProfile | null;
};
export function roomDjs(
  people: readonly Shown[],
  pictures: boolean,
): StageDj[] {
  return people.filter(onStage).map((p) => {
    const logo = pictures ? logoRef(profileOf(p)) : undefined;
    return {
      // The nickname one DJ gave another stays on that DJ's desk.
      name: p.name.trim(),
      color: djColor({
        role: p.role as Person["role"],
        color: p.color ?? undefined,
      }),
      ...(logo && { logo }),
    };
  });
}
const onStage = (p: Shown) =>
  p.live && p.access !== "listener" && !!p.name.trim();

export function stageDjs(
  { room, review, view }: Pick<Snapshot, "room" | "review" | "view">,
  me: { name: string; profile?: VrdexProfile | null },
  pictures: boolean,
): StageDj[] {
  if (review) return [];
  const { decks } = view.board;
  if (!room || room.role === "solo") {
    if (!me.name) return [];
    const saved = savedColor();
    const logo = pictures ? logoRef(me.profile) : undefined;
    return [
      {
        name: me.name,
        color: isHex(saved) ? saved : djColor({ role: "dj-1" }),
        ...(logo && { logo }),
      },
    ];
  }
  const { group } = room;
  if (!group || group.ended || !room.online) return [];
  const people = group.people.filter(onStage);
  // Room for eight. Those with a playing deck come first, in room order.
  const busy = people.filter((p) =>
    decks.some((d) => d.playing && d.owner === p.role),
  );
  const chosen = new Set([...busy, ...people].slice(0, 8));
  return roomDjs(
    people.filter((p) => chosen.has(p)),
    pictures,
  );
}
