// The VRDex account connected on trackselecta.com. The service proves which
// profiles it owns, so nobody types a handle.
import type { Status } from "./selecta-account";
import {
  accountProfile,
  getVrdexProfile,
  isVrdexProfile,
  storeVrdexProfile,
  type VrdexProfile,
} from "./vrdex-data.ts";

export type OwnProfile = VrdexProfile & { name: string; public: boolean };
export type VrdexLink = {
  state: "connected" | "reconnect";
  /** People only. A community never stands on stage. */
  people: OwnProfile[];
  chosen?: string;
};
export type VrdexAccount = {
  signedIn: boolean;
  /** This sign-in may read the connection. */
  allowed: boolean;
  /** Undefined until the service has answered, null without a connection. */
  link?: VrdexLink | null;
};

export function readLink(raw: unknown): VrdexLink | null {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (v.state === "reconnect") return { state: "reconnect", people: [] };
  if (v.state !== "connected" || !Array.isArray(v.profiles)) return null;
  const people = (v.profiles as Partial<OwnProfile & { type: string }>[])
    .filter((p) => p?.type === "person")
    .flatMap(({ name, public: shown, ...p }) =>
      isVrdexProfile(p) && typeof name === "string"
        ? [{ id: p.id, slug: p.slug, name, public: shown === true }]
        : [],
    );
  return {
    state: "connected",
    people,
    chosen: typeof v.chosen === "string" ? v.chosen : undefined,
  };
}

/** The one profile a room may see. */
export const roomProfile = (link: VrdexLink | null) =>
  link?.people.find((p) => p.id === link.chosen && p.public);

let state: VrdexAccount = { signedIn: false, allowed: false };
const listeners = new Set<() => void>();
export const vrdexAccount = () => state;
export function watchVrdexAccount(changed: () => void) {
  listeners.add(changed);
  return () => void listeners.delete(changed);
}

export function readVrdexAccount(info: Status) {
  const signedIn = info.configured && !info.lab;
  const link = signedIn
    ? info.vrdex === undefined
      ? state.signedIn
        ? state.link
        : undefined
      : readLink(info.vrdex)
    : undefined;
  const allowed = !!info.scopes?.includes("friends:read");
  state = { signedIn, allowed, link };
  keep(signedIn, link);
  for (const changed of listeners) changed();
}

// Everything that shows or sends this DJ's profile reads the saved one.
function keep(signedIn: boolean, link?: VrdexLink | null) {
  const mine = accountProfile();
  if (signedIn && link === undefined) return;
  const next = roomProfile(link ?? null);
  if (next) {
    if (mine?.id !== next.id || mine.slug !== next.slug)
      storeVrdexProfile(next, true);
    return;
  }
  const saved = getVrdexProfile();
  const hidden = link?.people.some((p) => p.id === saved?.id && !p.public);
  if (mine || hidden) storeVrdexProfile(null);
}
