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
import { keepLibrary, useSameLibrary } from "../same-library";
import { browse } from "../rekordbox";
import { withTrackTags } from "../track-tags";
import { updatedPlaylists, type Placement } from "../library-notes";
import { openKnownTracks, useEnrichment } from "../enrichment";
import { applyTags, readTags, linkedTags, type LocalTags } from "../local-tags";
import type { RefObject } from "react";

function savedTags() {
  try {
    return readTags(localStorage);
  } catch {
    return new Map<string, LocalTags>();
  }
}

export function useLibrary(snapshot?: Snapshot) {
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
  const steady = useSameLibrary(rawLibrary);
  const ids = steady.catalog?.native_ids;
  const songs = useMemo(() => {
    if (!tags.size) return steady.songs;
    const edits = linkedTags(tags, ids, songMap(steady.songs));
    return steady.songs.map((song) => applyTags(song, edits));
  }, [steady.songs, ids, tags]);
  // Match store listings against the credits the DJ sees, including corrections.
  const tagged = useMemo(
    () => (songs === steady.songs ? steady : { ...steady, songs }),
    [steady, songs],
  );
  const enriched = useEnrichment(tagged, snapshot);
  const lib = useMemo(() => withTrackTags(enriched), [enriched]);
  return { lib, rawLibrary, library, setTags };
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
  const pending = useRef<{
    running?: number;
    queued?: Promise<void>;
    resume?: () => void;
  }>({});
  const read = useCallback(
    async (serial: number) => {
      const state = pending.current;
      state.running = serial;
      // Normally there long before the library. A stalled store must not keep
      // the tracks away, their names then change once.
      const names = Promise.race([
        openKnownTracks(),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
      try {
        const base = libraryRef.current;
        const response = await send<Library | Placement>(
          "library",
          base.catalog ? { since: base.generation } : {},
        );
        if (serial !== request.current) return;
        const playlists =
          "placement" in response && updatedPlaylists(base, response);
        if (playlists) {
          library((prev) => ({
            ...prev,
            generation: response.generation,
            catalog: {
              ...base.catalog!,
              playlists,
            },
          }));
          return;
        }
        const data =
          "placement" in response ? await send<Library>("library") : response;
        if (serial === request.current) {
          const visible = await browse(data);
          await names;
          if (serial === request.current)
            library((prev) => ({
              ...keepLibrary(
                prev,
                reconcilePlays(visible, latest.current?.recent ?? []),
              ),
              generation: visible.generation,
            }));
        }
      } catch (err) {
        if (serial === request.current) complain(err);
      } finally {
        if (state.running === serial) {
          state.running = undefined;
          state.resume?.();
        }
        if (serial === request.current) setReadingLibrary(false);
      }
    },
    [library, latest],
  );
  const reload = useCallback(() => {
    const state = pending.current;
    ++request.current;
    if (state.queued) return state.queued;
    if (!state.running) {
      setReadingLibrary(true);
      return read(request.current);
    }
    // Vault notifications and the generation poll can describe the same
    // change. Share one follow-up, but let it pass a stalled IPC request.
    state.queued = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 100);
      state.resume = () => {
        clearTimeout(timer);
        resolve();
      };
    }).then(() => {
      state.queued = undefined;
      state.resume = undefined;
      return read(request.current);
    });
    return state.queued;
  }, [read]);
  return { request, readingLibrary, audioSettled, settleAudio, reload };
}
