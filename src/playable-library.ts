import { useMemo } from "react";
import type { Library } from "./api";
import { useFriendLibrary } from "./friend-client";
import { useSameLibrary } from "./same-library";
import { useSameLayout } from "./same-layout";
import { useShelf } from "./vault-state";
import { vaultIndex, withCloudTracks } from "./playable-sources";

// The catalog remains the source of truth for edits, sync and publishing.
// Only the view used to find and play tracks includes unmaterialized files.
export function usePlayableLibrary(collection: Library, live: boolean) {
  const folders = useShelf(true)?.folders;
  const index = useMemo(
    () => (folders?.length ? vaultIndex(folders) : undefined),
    [folders],
  );
  const available = useMemo(
    () => (index ? withCloudTracks(collection, index) : collection),
    [index, collection],
  );
  return useSameLayout(useSameLibrary(useFriendLibrary(available, live)));
}
