import { localStorage, watchTrackStorage } from "../window-storage.ts";
import { desktopSetup } from "../first-run";
import {
  useState,
  useRef,
  useCallback,
  useMemo,
  useEffect,
  type SetStateAction,
} from "react";
import { songMap, type Snapshot, type Library, send, complain } from "../api";
import { reconcilePlays } from "../music";
import { keepLibrary, useSameLibrary } from "../same-library";
import { useSameLayout } from "../same-layout";
import { browse } from "../rekordbox";
import { takeEarly } from "../early";
import { withTrackTags } from "../track-tags";
import { withAnswer, type Answer } from "../library-answer";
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
  const [rawLibrary, show] = useState<Library>({
    songs: [],
    demos: [],
    root: "",
    qa: "",
  });
  // An answer from the desk belongs to the newest library, also when a counted
  // play has not been drawn yet.
  const newest = useRef(rawLibrary);
  const library = useCallback((next: SetStateAction<Library>) => {
    newest.current = typeof next === "function" ? next(newest.current) : next;
    show(newest.current);
  }, []);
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
  const lib = useSameLayout(useMemo(() => withTrackTags(enriched), [enriched]));
  return { lib, rawLibrary, library, newest, setTags };
}

type Read = {
  /** The desk's count when a poll saw a change. The window may have it by now. */
  seen?: number;
  /** Also what changes without a step in the count, such as account badges. */
  whole?: boolean;
};

export function useLibraryRead(
  {
    library,
    newest,
  }: Pick<ReturnType<typeof useLibrary>, "library" | "newest">,
  latest: RefObject<Snapshot | undefined>,
) {
  const request = useRef(0);
  const [readingLibrary, setReadingLibrary] = useState(true);
  const [audioSettled, settleAudio] = useState(!desktopSetup);
  const pending = useRef<{
    running?: number;
    queued?: Promise<void>;
    resume?: () => void;
    timer?: ReturnType<typeof setTimeout>;
    /** What everybody who shares the next read asked for. */
    want?: Read;
    /** Set while a whole read has not arrived. */
    whole?: boolean;
  }>({});
  const read = useCallback(async () => {
    const state = pending.current;
    const { seen, whole = state.whole } = state.want ?? {};
    state.want = undefined;
    const { catalog, generation } = newest.current;
    if (seen !== undefined && seen === generation) return;
    const serial = ++request.current;
    state.running = serial;
    state.whole = whole;
    setReadingLibrary(true);
    // Normally there long before the library. A stalled store must not keep
    // the tracks away, their names then change once.
    const names = Promise.race([
      openKnownTracks(),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
    try {
      const response = await (catalog
        ? send<Library | Answer>("library", whole ? {} : { since: generation })
        : (takeEarly<Library>("library") ?? send<Library>("library")));
      if (serial !== request.current) return;
      const small = "tracks" in response;
      const next =
        small &&
        newest.current.generation === generation &&
        withAnswer(newest.current, response);
      if (next) {
        library(next);
        return;
      }
      const data = small ? await send<Library>("library") : response;
      if (serial === request.current) {
        const visible = await browse(data);
        await names;
        if (serial === request.current) {
          const next = reconcilePlays(visible, latest.current?.recent ?? []);
          const { generation } = visible;
          library({ ...keepLibrary(newest.current, next), generation });
          state.whole = undefined;
        }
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
  }, [library, newest, latest]);
  const reload = useCallback(
    (want: Read = {}) => {
      const state = pending.current;
      const poll = want.seen !== undefined;
      // An answer on its way can be older than what the caller just did. A
      // poll only needs another one if that answer doesn't bring its change.
      if (!poll) ++request.current;
      const prior = state.want;
      state.want = {
        seen:
          !prior || (poll && prior.seen !== undefined) ? want.seen : undefined,
        whole: want.whole || prior?.whole,
      };
      if (!state.running && !state.queued) return read();
      // Vault notifications and the generation poll can describe the same
      // change. Share one follow-up, but let it pass a stalled IPC request.
      state.queued ??= new Promise<void>((resolve) => {
        state.resume = resolve;
      }).then(() => {
        clearTimeout(state.timer);
        state.queued = undefined;
        state.resume = undefined;
        return read();
      });
      if (!poll || !prior) {
        clearTimeout(state.timer);
        state.timer = setTimeout(state.resume!, poll ? 3000 : 100);
      }
      return state.queued;
    },
    [read],
  );
  return { request, readingLibrary, audioSettled, settleAudio, reload };
}
