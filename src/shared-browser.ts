import type { Role, Song } from "./api";
import type { SharedCrate } from "./sharing";

// Keep provenance off local recordings, even if the same ID occurs in both
// libraries. Only a current, playable row may resolve a drag on the desk.
const origins = new WeakMap<Song, { owner: Role; token: string }>();
export const sharedOrigin = (song: Song) => origins.get(song);
export type RoomSource = SharedCrate & {
  source: string;
  items: Map<string, Song>;
};
export const roomSource = ({ owner, key }: SharedCrate) =>
  "room:" + JSON.stringify([owner, key]);
export function roomBrowser(crates: SharedCrate[]) {
  const sources = new Map<string, RoomSource>();
  const drops = new Map<string, Song>();
  for (const crate of crates) {
    const { owner, key } = crate;
    const source = roomSource(crate);
    const items = new Map<string, Song>();
    const tracks = crate.tracks.map((t) => {
      const token = "room:" + JSON.stringify([owner, key, t.id]);
      const row = {
        ...t,
        remote: true,
        unavailable: crate.dj
          ? t.unavailable
          : "The owner has disabled deck loading",
      };
      origins.set(row, { owner, token });
      if (!row.unavailable) drops.set(token, row);
      items.set(row.id, row);
      return row;
    });
    sources.set(source, { ...crate, source, items, tracks });
  }
  return { sources, drops };
}
