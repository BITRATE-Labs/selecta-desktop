import { nativeRows } from "./catalog-rows";
// Parsing a full collection can take several display frames. Do it on
// a dedicated worker, then return bounded portions to the virtual list.
import type { Imported, Playlist, SourceFolder } from "./music";
import type { Song } from "./api";
type Source = {
  items: Record<string, Imported>;
  covers?: string[];
  lists: Playlist[];
  outline?: SourceFolder[];
};
let rows: Song[] = [],
  lists: Playlist[] = [];
let cursor = 0;
let covers: string[] | undefined;
let outline: SourceFolder[] | undefined;
self.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => {
  void sendRows(data).catch(() => self.postMessage({ failed: true }));
};
async function sendRows(data: ArrayBuffer | null) {
  if (data) {
    const stream = new Blob([data])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const index: Source = await new Response(stream).json();
    lists = index.lists;
    covers = index.covers;
    outline = index.outline;
    rows = nativeRows(index.items);
  }
  const slice = rows.slice(cursor, cursor + 384);
  cursor += slice.length;
  self.postMessage({
    rows: slice,
    lists: cursor >= rows.length ? lists : undefined,
    covers: cursor >= rows.length ? covers : undefined,
    outline: cursor >= rows.length ? outline : undefined,
  });
}
