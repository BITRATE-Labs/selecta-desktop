import type { Role, Song } from "./api";
import type { SharedIndex } from "./sharing";
import { lent } from "./shared-browser.ts";
import { personKey } from "./source-sections.ts";

type Recording = { id: string; number: number; seconds: number };
export type CopyPage = {
  op: "copies";
  owner: Role;
  page: {
    revision: number;
    offset: number;
    rows: Recording[];
    next: number | null;
  };
};

type Grant = {
  name: string;
  revision: number;
  canLoad: boolean;
  complete: boolean;
  requested: boolean;
  offset: number | null;
  files: Map<number, Recording>;
};

const supplied = new WeakMap<
  Song,
  { original: Song; file: string; name: string }
>();
export const borrowedCopy = (song: Song) => supplied.get(song);
export const originalRow = (song: Song) => borrowedCopy(song)?.original ?? song;

// Only a real provider reference or an existing catalogue binding. A title,
// artist or numeric filename cannot distinguish two versions of a record.
export function missingNumber(row: Song) {
  if (!row.unavailable || row.privateTrack || row.remote || row.away) return;
  const reference = /^(?:bp:|ref:beatport:)([1-9]\d{0,9})$/.exec(row.id)?.[1];
  const number = row.beatport?.id ?? reference;
  if (!number || (reference && reference !== number)) return;
  if (row.beatport?.state === "separate" || !/^[1-9]\d{0,9}$/.test(number))
    return;
  return Number(number);
}

function sameLength(song: Song, file: Recording) {
  const duration = Number(song.meta?.TotalTime);
  // The catalogue reports seconds, while a file can include encoder padding.
  return (
    !file.seconds || !(duration > 0) || Math.abs(file.seconds - duration) <= 2
  );
}

/** A grant lives only until the first page of a replacement index. Unlike
 * browsing a playlist, playback must not rely on a stale page for continuity. */
export class RoomCopies {
  private grants = new Map<Role, Grant>();
  private exact = new Map<string, { owner: Role; name: string }>();
  updateExact(files: Record<string, Role>, people: ReadonlyMap<Role, string>) {
    this.exact.clear();
    for (const [id, owner] of Object.entries(files)) {
      const name = people.get(owner);
      if (name && /^[a-f0-9]{64}$/.test(id))
        this.exact.set(id, { owner, name });
    }
  }
  hasExact() {
    return this.exact.size > 0;
  }

  clear() {
    this.grants.clear();
    this.exact.clear();
  }

  forget(owner: Role) {
    this.grants.delete(owner);
    for (const [id, who] of this.exact)
      if (owner === who.owner) this.exact.delete(id);
  }

  index({ owner, revision, offset, lists, more }: SharedIndex, name: string) {
    if (!offset)
      this.grants.set(owner, {
        name,
        revision,
        canLoad: false,
        complete: false,
        requested: false,
        offset: 0,
        files: new Map(),
      });
    const grant = this.grants.get(owner);
    if (!grant || grant.revision !== revision) return;
    grant.canLoad ||= lists.some((list) => list.dj);
    grant.complete = !more;
  }

  // All panes share a single read. No reference, title or search query goes
  // to another DJ, and a browse-only list never causes a request.
  request(fetch: (owner: Role) => Promise<unknown>) {
    for (const [owner, grant] of this.grants) {
      if (!grant.canLoad || !grant.complete || grant.requested) continue;
      grant.requested = true;
      void fetch(owner).catch(() => {
        grant.requested = false;
      });
    }
  }

  accept({ owner, page }: CopyPage) {
    const grant = this.grants.get(owner);
    if (
      !grant?.requested ||
      grant.revision !== page.revision ||
      grant.offset !== page.offset
    )
      return false;
    for (const file of page.rows) {
      if (/^[a-f0-9]{64}$/.test(file.id) && !grant.files.has(file.number))
        grant.files.set(file.number, file);
    }
    grant.offset = page.next;
    return page.next == null;
  }

  resolve(song: Song): Song {
    // Recheck on the actual click, including drags started before revocation.
    const original = originalRow(song);
    if (
      original.roomContribution &&
      original.unavailable &&
      !original.privateTrack &&
      !original.privateList
    ) {
      const current = this.exact.get(original.id);
      if (!current) return original;
      const { owner, name } = current;
      const from = { owner, name, key: personKey(current) };
      const row = lent(
        { ...original, remote: true, from, unavailable: undefined },
        owner,
      );
      supplied.set(row, { original, name, file: original.id });
      return row;
    }
    const number = missingNumber(original);
    if (number === undefined) return original;
    for (const [owner, { files, name, offset }] of this.grants) {
      const file = files.get(number);
      if (offset !== null || !file || !sameLength(original, file)) continue;
      const from = { owner, name, key: personKey({ owner, name }) };
      const meta =
        file.seconds && !Number(original.meta?.TotalTime)
          ? { ...original.meta, TotalTime: String(file.seconds) }
          : original.meta;
      const row = lent(
        { ...original, remote: true, from, meta, unavailable: undefined },
        owner,
      );
      supplied.set(row, { original, name, file: file.id });
      return row;
    }
    return original;
  }
}
export const roomCopies = new RoomCopies();
