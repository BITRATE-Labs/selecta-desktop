import {
  browserTracks,
  listenStorage,
  localStorage,
} from "./window-storage.ts";
import { getSetting, setSetting } from "./settings-store.ts";
// Only consume public VRDex fields. No profile, photo, invite or operator
// credential belongs in a playback link or a saved event preview.
export type VrdexKind = "event" | "person";
export type VrdexProfile = { slug: string; id: string };
export type VrdexPerson = VrdexProfile & {
  displayName: string;
  hasPicture: boolean;
};
type Lookup = { slug: string; community?: string };
type Row = { label: string; start?: number };
export type PlayerLink = {
  label: string;
  type: "watch" | "stream" | "vrcdn";
  url: string;
};
export type VrdexEvent = {
  id: string;
  slug: string;
  title: string;
  club?: string;
  community?: string;
  eventDate?: string;
  start?: number;
  end?: number;
  doors?: number;
  cancelled: boolean;
  sequence: boolean;
  watch: boolean;
  lineup: Row[];
  players: PlayerLink[];
};
export const isVrdexSlug = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length >= 3 &&
  s.length <= 64 &&
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);

function object(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const label = (v: unknown) =>
  typeof v === "string"
    ? v
        .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
        .trim()
        .slice(0, 400)
    : "";
const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const time = (n: unknown) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15
    ? n
    : undefined;

export function parseVrdexInput(kind: VrdexKind, raw: string): Lookup | null {
  // A pasted URL supplies path components only. The native client chooses the origin.
  const text = raw.trim().toLowerCase();
  if (isVrdexSlug(text))
    return kind === "event" && text === "upcoming" ? null : { slug: text };
  const path = /^(?:https:\/\/)?vrdex\.net\/([a-z0-9/-]+?)\/?$/.exec(text)?.[1];
  if (!path) return null;
  const parts = path.split("/");
  const slug = parts.at(-1);
  if (!isVrdexSlug(slug)) return null;
  if (kind === "person") return parts.length === 1 ? { slug } : null;
  if (slug === "upcoming") return null;
  if (parts.length === 3 && parts[1] === "events" && isVrdexSlug(parts[0]))
    return { slug, community: parts[0] };
  return null;
}

export function parseVrdexPerson(
  raw: unknown,
  requestedSlug: string,
): VrdexPerson | null {
  if (
    !object(raw) ||
    !isVrdexSlug(requestedSlug) ||
    raw.slug !== requestedSlug ||
    raw.profileType !== "person" ||
    !validId(raw.id) ||
    !label(raw.displayName) ||
    time(raw.updatedAt) === undefined ||
    typeof raw.trustLabel !== "string"
  )
    return null;
  return {
    id: raw.id,
    slug: requestedSlug,
    displayName: label(raw.displayName),
    hasPicture: typeof raw.avatarImageUrl === "string" && !!raw.avatarImageUrl,
  };
}

// VRDex may normalize several platforms into one link. Never manufacture
// the missing counterpart or use a performer's slot as the event output.
function players(links: unknown): PlayerLink[] {
  if (!Array.isArray(links) || links.length > 128) return [];
  const listed: PlayerLink[] = [];
  for (const link of links) {
    if (
      !object(link) ||
      (link.type !== "watch" &&
        link.type !== "stream" &&
        link.type !== "vrcdn") ||
      link.presentation !== "copy" ||
      !link.label ||
      label(link.label) !== link.label ||
      typeof link.url !== "string"
    )
      continue;
    const candidate =
      /^https:\/\/stream\.vrcdn\.live\/live\/([A-Za-z0-9_-]{2,128})\.live\.ts$/.exec(
        link.url,
      ) ??
      /^rtspt:\/\/stream\.vrcdn\.live\/live\/([A-Za-z0-9_-]{2,128})$/.exec(
        link.url,
      );
    if (
      candidate &&
      !/^(about|api|dashboard|login|panel|privacy|status|terms|wiki)$/i.test(
        candidate[1],
      )
    )
      listed.push({ label: link.label, type: link.type, url: link.url });
  }
  return listed;
}
export function parseVrdexEvent(
  raw: unknown,
  requested: Lookup,
): VrdexEvent | null {
  if (
    !object(raw) ||
    !validId(raw.id) ||
    !isVrdexSlug(raw.slug) ||
    raw.slug !== requested.slug ||
    !label(raw.title) ||
    !object(raw.source) ||
    (requested.community && requested.community !== raw.communitySlug) ||
    (raw.status !== undefined &&
      raw.status !== "scheduled" &&
      raw.status !== "cancelled") ||
    typeof raw.watchSurfaceEnabled !== "boolean" ||
    (raw.watchMode !== "event_stream" && raw.watchMode !== "performer_sequence")
  )
    return null;
  const start = time(raw.startAt),
    end = time(raw.endAt),
    doors = time(raw.doorsOpenAt);
  let eventDate: string | undefined;
  if (raw.scheduleKind === "date_only") {
    if (
      typeof raw.eventDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(raw.eventDate) ||
      raw.startAt !== undefined ||
      raw.endAt !== undefined ||
      raw.doorsOpenAt !== undefined
    )
      return null;
    const date = new Date(raw.eventDate + "T00:00:00Z");
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== raw.eventDate
    )
      return null;
    eventDate = raw.eventDate;
  } else if (
    (raw.scheduleKind !== undefined && raw.scheduleKind !== "timed") ||
    start === undefined ||
    (raw.endAt !== undefined && (end === undefined || end <= start)) ||
    (raw.doorsOpenAt !== undefined && (doors === undefined || doors > start))
  )
    return null;
  const rows =
    Array.isArray(raw.lineup) && raw.lineup.length ? raw.lineup : raw.slots;
  if (rows !== undefined && (!Array.isArray(rows) || rows.length > 256))
    return null;
  const lineup: Row[] = [];
  for (const row of rows ?? []) {
    if (!object(row) || !label(row.displayLabel)) return null;
    // A shared set's displayLabel is a single line, even with several performers.
    lineup.push({
      label: label(row.displayLabel),
      start: eventDate ? undefined : time(row.startAt),
    });
  }
  return {
    id: raw.id,
    slug: raw.slug,
    title: label(raw.title),
    club: label(raw.communityName) || undefined,
    community: isVrdexSlug(raw.communitySlug) ? raw.communitySlug : undefined,
    eventDate,
    start,
    end,
    doors,
    lineup,
    cancelled: raw.status === "cancelled",
    sequence: raw.watchMode === "performer_sequence",
    watch: raw.watchSurfaceEnabled,
    players: players(raw.mediaLinks),
  };
}
export function eventPage(e: VrdexEvent) {
  return e.community
    ? "https://vrdex.net/" + e.community + "/events/" + e.slug
    : undefined;
}
// Match the start window of VRDex. The six-hour fallback does not turn an
// unknown end into a displayed schedule time. A URL never proves the feed is live.
export function playbackAvailability(e: VrdexEvent, now: number) {
  if (e.cancelled) return "Cancelled";
  if (e.start === undefined) return "Time to be announced";
  if (e.sequence) return "Each set has its own player on VRDex";
  if (!e.watch) return "No event playback";
  if (!e.players.length) return "No player links";
  if (!Number.isFinite(now) || now < (e.doors ?? e.start))
    return "Player links open when the event starts";
  if (now > (e.end ?? e.start + 6 * 60 * 60 * 1000)) return "Ended";
  return "";
}
export function playerUrl(e: VrdexEvent, target: PlayerLink, now: number) {
  if (playbackAvailability(e, now)) return null;
  return (
    e.players.find(
      (link) =>
        link.label === target.label &&
        link.type === target.type &&
        link.url === target.url,
    )?.url ?? null
  );
}
export const isVrdexProfile = (v: unknown): v is VrdexProfile =>
  object(v) && isVrdexSlug(v.slug) && validId(v.id);

const profileKey = "selecta.vrdex.profile.v1";
// A track edit in another tab never changes a DJ's name or portrait.
export function watchDjProfile(update: () => void) {
  window.addEventListener("selecta-profile", update);
  const stop = listenStorage((key) => {
    if (
      !browserTracks ||
      key === null ||
      key === profileKey ||
      key === "selecta-room-name"
    )
      update();
  });
  return () => {
    window.removeEventListener("selecta-profile", update);
    stop();
  };
}
function savedProfile() {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(profileKey) ?? "null",
    );
    if (isVrdexProfile(value))
      return {
        profile: { slug: value.slug, id: value.id },
        account: (value as { account?: unknown }).account === true,
      };
  } catch {
    /* A missing or damaged preference never enables sharing. */
  }
}
export const getVrdexProfile = (): VrdexProfile | null =>
  savedProfile()?.profile ?? null;
/** The same, only when the connected VRDex account proved it. */
export function accountProfile(): VrdexProfile | null {
  const saved = savedProfile();
  return saved?.account ? saved.profile : null;
}
export const showVrdexPictures = () => getSetting("vrdex.pictures");
export function storeVrdexProfile(
  profile: VrdexProfile | null,
  account = false,
) {
  if (!profile) {
    localStorage.removeItem(profileKey);
    if (typeof window !== "undefined")
      window.dispatchEvent(new Event("selecta-profile"));
    return;
  }
  if (!isVrdexSlug(profile.slug) || !validId(profile.id))
    throw Error("Invalid profile");
  localStorage.setItem(
    profileKey,
    JSON.stringify({
      slug: profile.slug,
      id: profile.id,
      ...(account && { account }),
    }),
  );
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("selecta-profile"));
}
export function storeVrdexPictures(enabled: boolean) {
  setSetting("vrdex.pictures", enabled);
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("selecta-profile"));
}
