import { desktopSetup } from "../first-run";
import { useState, useRef, useCallback, useMemo, useLayoutEffect } from "react";
import { songMap, type Snapshot, type Library, send, complain } from "../api";
import { reconcilePlays } from "../music";
import { browse } from "../rekordbox";
import { withTrackTags } from "../track-tags";
import { useEnrichment } from "../enrichment";
import { applyTags, readTags, linkedTags, type LocalTags } from "../local-tags";
import type { RefObject } from "react";

type Placement = {
  generation: number;
  placement: { key: string; ids: string[]; rows?: string[] };
};

export function useLibrary() {
  const [rawLibrary, library] = useState<Library>({
    songs: [],
    demos: [],
    root: "",
    qa: "",
  });
  const [tags, setTags] = useState<Map<string, LocalTags>>(() => {
    try {
      return readTags(localStorage);
    } catch {
      return new Map();
    }
  });
  const enriched = useEnrichment(rawLibrary);
  const lib = useMemo(() => {
    if (!tags.size) return withTrackTags(enriched);
    const edits = linkedTags(
      tags,
      enriched.catalog?.native_ids,
      songMap(enriched.songs),
    );
    return withTrackTags({
      ...enriched,
      songs: enriched.songs.map((song) => applyTags(song, edits)),
    });
  }, [enriched, tags]);
  return { lib, rawLibrary, library, setTags };
}

function applies(
  base: Library,
  response: Library | Placement,
): response is Placement {
  return !!(
    "placement" in response &&
    base.catalog &&
    base.generation !== undefined &&
    response.generation === base.generation + 1 &&
    base.catalog.playlists.some((l) => l.key === response.placement.key) &&
    response.placement.ids.every((id) => songMap(base.songs).has(id))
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
              l.key === response.placement.key
                ? {
                    ...l,
                    ids: response.placement.ids,
                    rows: response.placement.rows,
                  }
                : l,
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
