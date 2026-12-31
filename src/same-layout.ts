import { useMemo, useRef } from "react";
import type { Library } from "./api";
import { keepLayout } from "./library-catalog";

/** Every step that adds something to the rows makes a new list of them. The
 * folder tree can stay as long as the files in it are the same. */
export function useSameLayout(lib: Library) {
  const last = useRef(lib.songs);
  return useMemo(() => {
    keepLayout(last.current, lib.songs);
    last.current = lib.songs;
    return lib;
  }, [lib]);
}
