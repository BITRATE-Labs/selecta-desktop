// Rows in the DJ's own playlists for tracks of another DJ or computer.
import type { Song } from "./api";
import { computerOrigin, computerSource, isComputer } from "./computer-rows";
import { lent, sharedOrigin } from "./shared-browser";
import { roomCopies } from "./room-copies";
import { deviceOf, roleOf } from "./sharing";

export type Row = [id: string, label: Record<string, string>];
/** What a playlist keeps of a track until its file is here. */
export function rowOf(song: Song): Row {
  const dj = sharedOrigin(song);
  const far = computerOrigin(song.id);
  // Other rows of a computer have no file identity until the desk copies them.
  const known = far && /^([0-9a-f]{64}$|ref:)/.test(far.key);
  return [
    known ? far.key : song.id,
    {
      title: song.title,
      artist: song.artist,
      key: song.key,
      bpm: song.tagged ? String(song.marks.bpm) : "",
      seconds: song.meta?.TotalTime ?? "",
      from: dj
        ? deviceOf(dj.owner)
        : far
          ? computerSource(far.computer)
          : (song.away ?? ""),
    },
  ];
}
/** The same row as its owner can supply it now, or the row as it is. */
export function supplied(rowInList: Song): Song {
  const song = roomCopies.resolve(rowInList);
  const { id, away } = song;
  if (!song.unavailable || !away || song.roomContribution) return song;
  const row = { ...song, remote: true, unavailable: undefined };
  if (isComputer(away))
    return isComputer(id) ? row : { ...row, id: away + ":" + id };
  const owner = roleOf(away);
  return owner ? lent(row, owner) : song;
}
