import { localStorage, watchTrackStorage } from "../window-storage.ts";
import { desktopSetup } from "../first-run";
import {
  useState,
  useRef,
  useCallback,
  useMemo,
  useLayoutEffect,
  useEffect,
} from "react";
import { songMap, type Snapshot, type Library, send, complain } from "../api";
import { reconcilePlays } from "../music";
import { browse } from "../rekordbox";
import { withTrackTags } from "../track-tags";
import { placedRows } from "../library-notes";
import { useEnrichment } from "../enrichment";
import { applyTags, readTags, linkedTags, type LocalTags } from "../local-tags";
import type { RefObject } from "react";

type Placement = {
  generation: number;
  placement: Parameters<typeof placedRows>[1];
};

function savedTags() {
  try {
    return readTags(localStorage);
  } catch {
    return new Map<string, LocalTags>();
  }
}

export function useLibrary() {
  const [rawLibrary, library] = useState<Library>({
    songs: [],
    demos: [],
    root: "",
    qa: "",
  });
  const [tags, setTags] = useState(savedTags);
  useEffect(
    () =>
      watchTrackStorage("selecta-track-tags-v1", () => setTags(savedTags())),
    [],
  );
  const ids = rawLibrary.catalog?.native_ids;
  const songs = useMemo(() => {
    if (!tags.size) return rawLibrary.songs;
    const edits = linkedTags(tags, ids, songMap(rawLibrary.songs));
    return rawLibrary.songs.map((song) => applyTags(song, edits));
  }, [rawLibrary.songs, ids, tags]);
  // Match store listings against the credits the DJ sees, including corrections.
  const tagged = useMemo(
    () => (songs === rawLibrary.songs ? rawLibrary : { ...rawLibrary, songs }),
    [rawLibrary, songs],
  );
  const enriched = useEnrichment(tagged);
  const lib = useMemo(() => withTrackTags(enriched), [enriched]);
  return { lib, rawLibrary, library, setTags };
}

function applies(
  base: Library,
  response: Library | Placement,
): response is Placement {
  if (
    !("placement" in response) ||
    base.generation === undefined ||
    response.generation !== base.generation + 1
  )
    return false;
  const { key, ids } = response.placement;
  const prior = base.catalog?.playlists.find((l) => l.key === key);
  if (!prior) return false;
  // The last occurrence of a remote reference may have left the library.
  const songs = songMap(base.songs);
  return (
    prior.ids.every((id) => !songs.get(id)?.unavailable) &&
    ids.every((id) => songs.has(id))
  );
}

export function useLibraryRead(
  { rawLibrary, library }: ReturnType<typeof useLibrary>,
  latest: RefObject<Snapshot | undefined>,
) {
  const request = useRef(0);
  const [readingLibrary, setReadingLibrary] = useState(true);
  const [audioSettled, settleAudio] = useState(!desktopSetup);
  const libraryRef = useRef(rawLibrary);
  useLayoutEffect(() => {
    libraryRef.current = rawLibrary;
  }, [rawLibrary]);
  const reload = useCallback(async () => {
    const serial = ++request.current;
    setReadingLibrary(true);
    try {
      const base = libraryRef.current;
      const response = await send<Library | Placement>(
        "library",
        base.catalog ? { since: base.generation } : {},
      );
      if (serial !== request.current) return;
      if (applies(base, response)) {
        library((prev) => ({
          ...prev,
          generation: response.generation,
          catalog: {
            ...base.catalog!,
            playlists: base.catalog!.playlists.map((l) =>
              placedRows(l, response.placement),
            ),
          },
        }));
        return;
      }
      const data =
        "placement" in response ? await send<Library>("library") : response;
      if (serial === request.current) {
        const visible = await browse(data);
        if (serial === request.current)
          library(reconcilePlays(visible, latest.current?.recent ?? []));
      }
    } catch (err) {
      complain(err);
    } finally {
      if (serial === request.current) setReadingLibrary(false);
    }
  }, [library, latest]);
  return { request, readingLibrary, audioSettled, settleAudio, reload };
}
