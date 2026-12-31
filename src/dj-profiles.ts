// The VRDex profile that belongs to a DJ in this room. An account can prove
// one through the contact the DJ shares. Otherwise it is the one they chose.
import { roomContacts } from "./share-contacts.ts";
import { isVrdexProfile, type VrdexProfile } from "./vrdex-data.ts";
import type { Person, Room } from "./desk-snapshot";
import type { FriendClient } from "./friend-vault";

type Ask = NonNullable<FriendClient["room"]>;
const proven = new Map<string, VrdexProfile | undefined>();
const listeners = new Set<() => void>();
let version = 0;
export const profilesVersion = () => version;
export function watchProfiles(changed: () => void) {
  listeners.add(changed);
  return () => void listeners.delete(changed);
}

export const profileOf = (p: {
  contact?: Person["contact"];
  profile?: VrdexProfile | null;
}) => (p.contact && proven.get(p.contact)) || p.profile;

/** Ask once for each contact. A contact lasts for one visit to a room. */
export function proveProfiles(room: Room | undefined, ask: Ask | undefined) {
  if (!ask) return;
  for (const { card } of roomContacts(room)) {
    if (proven.has(card)) continue;
    if (proven.size >= 64) proven.delete(proven.keys().next().value!);
    proven.set(card, undefined);
    void ask<{ vrdex?: unknown }>("identify", { card }).then(
      ({ vrdex }) => {
        if (!isVrdexProfile(vrdex) || !proven.has(card)) return;
        proven.set(card, { id: vrdex.id, slug: vrdex.slug });
        version++;
        for (const changed of listeners) changed();
      },
      () => {
        // Selecta may be out of reach. Ask again with a later room update.
        setTimeout(() => proven.delete(card), 60000);
      },
    );
  }
}
