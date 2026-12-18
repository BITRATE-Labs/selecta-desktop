import { useEffect, useState } from "react";
import { send } from "./api";

// Share a pending read when two decks take the same edit. The component
// is keyed by the edit so a slow result never replaces another sleeve.
const reads = new Map<string, Promise<string | null>>();

export function Cover({ id }: { id: string }) {
  const [url, show] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    let result = reads.get(id);
    if (!result) {
      result = send<string | null>("cover", { id })
        .catch(() => null)
        .finally(() => reads.delete(id));
      reads.set(id, result);
    }
    void result.then((value) => {
      if (current) show(value);
    });
    return () => {
      current = false;
    };
  }, [id]);
  return url ? (
    <img
      className="deckCover"
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onError={() => show(null)}
    />
  ) : null;
}
