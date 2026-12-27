import type { Library } from "../../src/api";

type Response = Library & {
  song_patch?: { remove: string[]; positions: number[] };
};

/** The worklet keeps the order, the page keeps the displayed rows. Each
 * request captures its own starting list so concurrent reads cannot apply a
 * reply to a newer list. A stale version gets a full snapshot from the desk.
 */
export class LibraryRows {
  private current?: Library;
  async read(
    ask: (version: number | null) => Promise<Response>,
  ): Promise<Library> {
    const base = this.current;
    const { song_patch: patch, ...next } = await ask(base?.generation ?? null);
    // A slow reply must not bring back a disconnected visit.
    if (this.current && (next.generation ?? 0) < (this.current.generation ?? 0))
      return this.current;
    if (patch && base && !patch.remove.length && !next.songs.length) {
      next.songs = base.songs;
    } else if (patch && base) {
      const removed = new Set(patch.remove);
      const songs = base.songs.filter((song) => !removed.has(song.id));
      next.songs.forEach((song, i) =>
        songs.splice(patch.positions[i], 0, song),
      );
      next.songs = songs;
    }
    this.current = next;
    return next;
  }
}
