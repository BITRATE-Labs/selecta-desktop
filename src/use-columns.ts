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

export function useColumns(
  p: Shelf,
  tree: RefObject<HTMLDivElement | null>,
  playlistNotes: boolean,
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
    () => (playlistNotes ? fields : fields.filter((k) => k !== "playlistNote")),
    [fields, playlistNotes],
  );
  return { fields, visible, automatic };
}
