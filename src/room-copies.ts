import type { Role, Song } from "./api";
import type { SharedIndex } from "./sharing";
import { lent } from "./shared-browser.ts";
import { personKey } from "./source-sections.ts";

import {
  lockedRecording,
  conflictingCodes,
  fileIdPattern,
  isPlaylistReference,
  recordingCode,
  recordingDetails,
} from "./playlist-recording.ts";
import { spotifyTrack, tidalTrack } from "./spotify-playlists.ts";

type Credit = {
  title?: string;
  artist?: string;
  mix?: string;
  spotify?: string;
  tidal?: string;
  isrc?: string;
  ms: number;
};
type Recording = {
  id: string;
  number: number;
  seconds: number;
  recording?: Credit;
};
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
  files: Map<string, Recording[]>;
};

const supplied = new WeakMap<
  Song,
  { original: Song; file: string; name: string }
>();
export const borrowedCopy = (song: Song) => supplied.get(song);
export const originalRow = (song: Song) => borrowedCopy(song)?.original ?? song;

// Only a real provider reference or an existing catalogue binding. A title,
// artist or numeric filename cannot distinguish two versions of a record.
function missingNumber(row: Song) {
  const reference = /^(?:bp:|ref:beatport:)([1-9]\d{0,9})$/.exec(row.id)?.[1];
  const number = row.beatport?.id ?? reference;
  if (!number || (reference && reference !== number)) return;
  if (row.beatport?.state === "separate" || !/^[1-9]\d{0,9}$/.test(number))
    return;
  return Number(number);
}

function creditKeys(r: Credit) {
  const keys: string[] = [];
  if (r.spotify && /^[a-zA-Z0-9]{22}$/.test(r.spotify))
    keys.push("spotify:" + r.spotify);
  if (r.tidal && /^[1-9]\d{0,18}$/.test(r.tidal)) keys.push("tidal:" + r.tidal);
  if (r.isrc && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(r.isrc))
    keys.push("code:" + r.isrc);
  const label = recordingDetails(r.title ?? "", r.artist ?? "", r.mix);
  if (label && r.ms > 0) keys.push("credits:" + label);
  return keys;
}

function playlistCredit(song: Song, ms: number): Credit {
  const meta = song.meta;
  return {
    title: song.title,
    artist: song.artist,
    mix: meta?.Mix,
    spotify: song.id.startsWith("ref:spotify:")
      ? song.id.slice(12)
      : (meta?.SpotifyID ?? spotifyTrack(meta?.Location)),
    tidal: song.id.startsWith("ref:tidal:")
      ? song.id.slice(10)
      : (meta?.TIDALID ?? tidalTrack(meta?.Location)),
    isrc: recordingCode(meta?.ISRC),
    ms,
  };
}

function needsCopy(song: Song) {
  return (
    song.unavailable &&
    !lockedRecording(song) &&
    !song.remote &&
    !song.friendPlay &&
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
  const id = wantedFile(song);
  if (id) return { keys: [id] };
  if (song.roomContribution || song.away) return;
  const ms = Math.round(Number(song.meta?.TotalTime) * 1000) || 0;
  // Keep explicit Beatport splits, corrections and rejected bindings intact.
  if (song.beatport || /^(bp:|ref:beatport:)/.test(song.id)) {
    const number = missingNumber(song);
    return number
      ? { keys: ["bp:" + number], credit: { ms } as Credit }
      : undefined;
  }
  if (!isPlaylistReference(song) && !(song.nativeRow && song.listRow)) return;
  const credit = playlistCredit(song, ms);
  const keys = creditKeys(credit);
  return keys.length ? { keys, credit } : undefined;
}
export const missingRecording = (song: Song) => !!wanted(song);

function agrees(key: string, ref: Credit | undefined, file: Recording) {
  if (!ref) return true;
  const r = file.recording,
    ms = r?.ms || file.seconds * 1000;
  if (ms > 0 && ref.ms > 0 && Math.abs(ms - ref.ms) > 2000) return false;
  if (key.startsWith("bp:")) return true;
  if (!r) return false;
  if (conflictingCodes(ref, r)) return false;
  const label = recordingDetails(ref.title ?? "", ref.artist ?? "", ref.mix);
  return (
    !label || label === recordingDetails(r.title ?? "", r.artist ?? "", r.mix)
  );
}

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
    { ...original, remote: true, from, meta, unavailable: undefined },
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
      const keys = [file.id];
      if (file.number) keys.push("bp:" + file.number);
      if (file.recording) keys.push(...creditKeys(file.recording));
      for (const key of keys) {
        const entries = grant.files.get(key);
        if (entries) entries.push(file);
        else grant.files.set(key, [file]);
      }
    }
    grant.offset = page.next;
    return page.next == null;
  }

  private match(key: string, credit?: Credit) {
    let match: { owner: Role; name: string; file: Recording } | undefined;
    for (const [owner, grant] of this.grants) {
      if (grant.offset !== null) continue;
      for (const file of grant.files.get(key) ?? []) {
        if (!agrees(key, credit, file)) continue;
        // Do not silently choose between different files when all we have
        // is a credit and duration. The same recording can have two hosts.
        if (match && match.file.id !== file.id && key.startsWith("credits:"))
          return;
        match ??= { owner, name: grant.name, file };
      }
    }
    return match;
  }

  resolve(song: Song): Song {
    // Recheck on the actual click, including drags started before revocation.
    const original = originalRow(song);
    const ref = wanted(original);
    if (!ref) return original;
    const current = this.exact.get(ref.keys[0]);
    if (current)
      return borrow(original, current.owner, current.name, ref.keys[0]);
    for (const key of ref.keys) {
      const match = this.match(key, ref.credit);
      if (match) {
        const { owner, name, file } = match;
        return borrow(
          original,
          owner,
          name,
          file.id,
          (file.recording?.ms ?? 0) / 1000 || file.seconds,
        );
      }
    }
    return original;
  }
}
export const roomCopies = new RoomCopies();
