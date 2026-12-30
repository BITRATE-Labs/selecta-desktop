import type { Room } from "./desk-snapshot";
import type { Person } from "./selecta-data";

export type AccountCall = <T>(
  op: string,
  fields?: Record<string, unknown>,
) => Promise<T>;
export type Contact = {
  card: string;
  name: string;
  role: string;
  visit: string;
};
export type Identity = {
  memberId: string;
  displayName: string;
  state?: "self" | "new" | "incoming" | "sent" | "friend";
};
export type Recipient = Identity & {
  proof: { friend: true } | { code: string } | { card: string };
  contact?: Contact;
};

export function roomContacts(room?: Room | null): Contact[] {
  const group = room?.group;
  if (!room?.online || !group || group.ended || !group.settings?.friend_cards)
    return [];
  return group.people.flatMap((p) =>
    p.role !== room.role &&
    p.live &&
    p.connected &&
    p.access !== "listener" &&
    p.contact &&
    /^[a-f0-9]{48}$/.test(p.contact)
      ? [{ card: p.contact, name: p.name, role: p.role, visit: room.invite }]
      : [],
  );
}
export function stillHere(room: Room | null | undefined, expected: Contact) {
  return roomContacts(room).some(
    (c) =>
      c.role === expected.role &&
      c.card === expected.card &&
      c.visit === expected.visit &&
      c.name === expected.name,
  );
}
export function friendRecipient(person: Person): Recipient {
  return {
    memberId: person.id,
    displayName: person.name,
    proof: { friend: true },
  };
}
export function friendCode(link: string) {
  const code =
    /^https:\/\/trackselecta\.com\/friend\/([a-zA-Z0-9_-]{1,128})\/?(?:[?#]\S*)?$/.exec(
      link.trim(),
    );
  if (!code) throw Error("Paste a Selecta friend link.");
  return code[1];
}

// Resolve only the contact the DJ chose. Never send a room roster or invite.
export async function identify(
  ask: AccountCall,
  member: string,
  source: Contact | string,
): Promise<Recipient> {
  const byLink = typeof source === "string";
  const proof = byLink ? { code: friendCode(source) } : { card: source.card };
  const person = await ask<Identity>(
    byLink ? "friend_track_identify" : "friend_room_identify",
    byLink ? proof : { args: proof },
  );
  if (
    !person?.memberId ||
    !person.displayName ||
    person.memberId === member ||
    person.state === "self"
  )
    throw Error("Choose another Selecta account.");
  return { ...person, proof, contact: byLink ? undefined : source };
}

export type Grant = {
  shareId: string;
  entryId: string;
  memberId: string;
  displayName: string;
  filename: string;
};
export type GrantPage = { page: Grant[]; cursor: string | null };
export function grants(
  ask: AccountCall,
  entryId?: string,
  cursor: string | null = null,
) {
  return ask<GrantPage>("friend_track_grants", { args: { entryId, cursor } });
}
export async function withdraw(
  ask: AccountCall,
  { shareId, entryId, memberId }: Grant,
) {
  const result = await ask<{ revoked: boolean }>("friend_track_revoke", {
    args: { shareId, entryId, memberId },
  });
  if (!result?.revoked) throw Error("Refresh and check access.");
}
export function targetOf({ memberId, displayName, proof }: Recipient) {
  return { memberId, displayName, proof };
}

export function address(name: string, id: string) {
  return name + " · " + id.slice(-6);
}
