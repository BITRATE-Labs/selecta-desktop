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

// Playlist rows. A row asks only after it has stayed on screen for a moment,
// two tags are read at a time, and only a 64 px copy is kept.
// ponytail: a missing cover is remembered until restart, and nothing is saved
// to disk. Add a disk cache with file dates if retagged files must refresh.
const sleeves = new Map<string, string | null>();
const waiting: (() => Promise<void>)[] = [];
let busy = 0;
function next() {
  const job = busy < 2 && waiting.shift();
  if (!job) return;
  busy++;
  void job().finally(() => {
    busy--;
    next();
  });
}
async function shrink(url: string | null) {
  if (!url) return null;
  const image = new Image();
  image.src = url;
  await image.decode();
  const side = Math.min(image.naturalWidth, image.naturalHeight),
    canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const small = await createImageBitmap(
    image,
    (image.naturalWidth - side) / 2,
    (image.naturalHeight - side) / 2,
    side,
    side,
    { resizeWidth: 64, resizeHeight: 64, resizeQuality: "medium" },
  );
  canvas.getContext("2d")!.drawImage(small, 0, 0);
  small.close();
  return canvas.toDataURL("image/webp", 0.8);
}

export function Sleeve({ id, skip }: { id: string; skip?: boolean }) {
  const [url, show] = useState(sleeves.get(id) ?? null);
  useEffect(() => {
    if (skip || sleeves.has(id)) return;
    let current = true;
    const timer = setTimeout(() => {
      waiting.push(async () => {
        if (!current) return;
        if (!sleeves.has(id)) {
          const small = await send<string | null>("cover", { id })
            .then(shrink)
            .catch(() => null);
          if (sleeves.size >= 2000)
            sleeves.delete(sleeves.keys().next().value!);
          sleeves.set(id, small);
        }
        if (current) show(sleeves.get(id) ?? null);
      });
      next();
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, skip]);
  return url ? (
    <img className="sleeve" src={url} alt="" draggable={false} />
  ) : (
    <i className="sleeve" />
  );
}
