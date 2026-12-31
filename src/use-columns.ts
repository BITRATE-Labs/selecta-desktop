import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useTextScale } from "./display";
import { fitColumns } from "./column-fit";
import { chosen, subscribeSettings } from "./settings-store";
import { shown, type Shelf } from "./library-state";

/** A list of mixes keeps its width for the other track and the positions. */
export function useColumns(
  p: Shelf,
  tree: RefObject<HTMLDivElement | null>,
  playlistNotes: boolean,
  mixes: boolean,
) {
  const automatic = useSyncExternalStore(
    subscribeSettings,
    () => !chosen("browse.columns@" + p.identity),
  );
  const scale = useTextScale();
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const list = tree.current?.querySelector<HTMLElement>(".songs");
    if (!automatic || !list) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry.contentRect.width)),
    );
    observer.observe(list);
    return () => observer.disconnect();
  }, [tree, automatic]);
  const saved = shown(p).fields;
  const fields = useMemo(
    () =>
      automatic ? fitColumns(saved, width, scale, p.sizes, p.sort.by) : saved,
    [saved, automatic, width, scale, p.sizes, p.sort.by],
  );
  const visible = useMemo(
    () =>
      mixes
        ? fields.filter((k) => k === "bpm" || k === "key")
        : playlistNotes
          ? fields
          : fields.filter((k) => k !== "playlistNote"),
    [fields, playlistNotes, mixes],
  );
  return { fields, visible, automatic };
}
