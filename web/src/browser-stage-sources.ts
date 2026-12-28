import type { Library, Snapshot } from "../../src/api";
import { songMap } from "../../src/library-data.ts";
import { links, privateTracks } from "../../src/library-catalog.ts";

type Acquire = (
  name: string,
) => Promise<{ url: string; release: () => void } | undefined>;

/** Decoder lifetimes include the time spent looking up a local Blob. */
export async function sceneUrl(
  acquire: Acquire,
  name: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const lease = await acquire(name);
  if (signal.aborted || !lease?.url.startsWith("blob:")) {
    lease?.release();
    signal.throwIfAborted();
    throw Error("This scene needs a local file that is no longer available.");
  }
  signal.addEventListener("abort", lease.release, { once: true });
  return lease.url;
}

/** Room ownership and privacy can differ from a local file with the same ID.
 * Hide uncertain titles and covers until a matching local library is known. */
export function publicSongs(library?: Library) {
  const catalog = library?.catalog;
  const privacy = privateTracks(catalog, links(catalog));
  const rows = library && songMap(library.songs);
  return (snapshot: Pick<Snapshot, "generation" | "room">, id: string) => {
    if (
      !catalog ||
      snapshot.room ||
      snapshot.generation !== library?.generation
    )
      return;
    if (
      privacy.privateMarks.has(id) ||
      privacy.covered.has(id) ||
      privacy.privateFromList.has(id)
    )
      return;
    const row = rows?.get(id);
    if (!row || row.privateTrack || row.privateList || row.remote || row.away)
      return;
    return { title: row.title, artist: row.artist, key: row.key };
  };
}
