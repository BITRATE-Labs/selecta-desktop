import type { Role, Song } from "./api";
import type { SharedIndex } from "./sharing";
import { lent } from "./shared-browser.ts";
import { personKey } from "./source-sections.ts";

import {
  lockedRecording,
  fileIdPattern,
  isPlaylistReference,
  recordingOf,
  setApart,
} from "./playlist-recording.ts";
import { bestCopy, titleKey, type Recording } from "./recording-match.ts";

type Offer = {
  id: string;
  number: number;
  seconds: number;
  recording?: Omit<Recording, "seconds" | "beatport"> & { ms: number };
};
export type CopyPage = {
  op: "copies";
  owner: Role;
  page: {
    revision: number;
    offset: number;
    rows: Offer[];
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
  files: Map<string, Offer[]>;
};

const supplied = new WeakMap<
  Song,
  { original: Song; file: string; name: string }
>();
export const borrowedCopy = (song: Song) => supplied.get(song);
export const originalRow = (song: Song) => borrowedCopy(song)?.original ?? song;

const length = ({ recording, seconds }: Offer) =>
  (recording?.ms ?? 0) / 1000 || seconds;
const offered = (file: Offer): Recording => ({
  ...file.recording,
  seconds: length(file),
  beatport: file.number ? String(file.number) : undefined,
});

// Every way to look a recording up. compareRecordings still decides.
function lookupKeys(r: Recording) {
  const title = titleKey(r.title, r.mix);
  return [
    r.beatport && "bp:" + r.beatport,
    r.spotify && "spotify:" + r.spotify,
    r.tidal && "tidal:" + r.tidal,
    r.isrc && "code:" + r.isrc,
    title && "title:" + title,
  ].filter((key) => !!key) as string[];
}

function needsCopy(song: Song) {
  return (
    // A copy in the room is already here. One in a friend's Vault comes next.
    (song.unavailable || song.friendPlay) &&
    !lockedRecording(song) &&
    !song.remote &&
    !song.vaultEntry
  );
}

function wantedFile(song: Song) {
  if (fileIdPattern.test(song.id)) return song.id;
  return song.fileId && fileIdPattern.test(song.fileId)
    ? song.fileId
    : undefined;
}

function wanted(song: Song) {
  if (!needsCopy(song)) return;
  const file = wantedFile(song);
  if (file) return { file } as { file: string };
  if (song.roomContribution || song.away) return;
  if (setApart(song)) return;
  if (!isPlaylistReference(song) && !(song.nativeRow && song.listRow)) return;
  const recording = recordingOf(song);
  return lookupKeys(recording).length ? { recording } : undefined;
}
export const missingRecording = (song: Song) => !!wanted(song);

function borrow(
  original: Song,
  owner: Role,
  name: string,
  file: string,
  seconds?: number,
) {
  const from = { owner, name, key: personKey({ owner, name }) };
  const meta =
    seconds && !Number(original.meta?.TotalTime)
      ? { ...original.meta, TotalTime: String(seconds) }
      : original.meta;
  const row = lent(
    {
      ...original,
      remote: true,
      from,
      meta,
      unavailable: undefined,
      friendPlay: undefined,
    },
    owner,
  );
  supplied.set(row, { original, name, file });
  return row;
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
      if (!fileIdPattern.test(file.id)) continue;
      for (const key of [file.id, ...lookupKeys(offered(file))]) {
        const entries = grant.files.get(key);
        if (entries) entries.push(file);
        else grant.files.set(key, [file]);
      }
    }
    grant.offset = page.next;
    return page.next == null;
  }

  private find(keys: string[]) {
    const found = new Set<{ owner: Role; name: string; file: Offer }>();
    for (const [owner, { name, offset, files }] of this.grants) {
      if (offset !== null) continue;
      for (const key of keys)
        for (const file of files.get(key) ?? [])
          found.add({ owner, name, file });
    }
    return found;
  }

  resolve(song: Song): Song {
    // Recheck on the actual click, including drags started before revocation.
    const original = originalRow(song);
    const ref = wanted(original);
    if (!ref) return original;
    if ("file" in ref) {
      const current = this.exact.get(ref.file);
      const [match] = this.find([ref.file]);
      const from = current ?? match;
      return from
        ? borrow(
            original,
            from.owner,
            from.name,
            ref.file,
            current ? undefined : length(match!.file),
          )
        : original;
    }
    const match = bestCopy(
      ref.recording,
      this.find(lookupKeys(ref.recording)),
      ({ file }) => offered(file),
    );
    if (!match) return original;
    const { owner, name, file } = match;
    return borrow(original, owner, name, file.id, length(file));
  }
}
export const roomCopies = new RoomCopies();
