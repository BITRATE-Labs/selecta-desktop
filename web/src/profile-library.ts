import { profileDatabase } from "../../src/window-storage.ts";
import { savedTransaction } from "./profile-db.ts";
import { openShelf, saveShelf } from "./profile-catalog.ts";

// The old single-profile catalogue stays readable in its original key.
// Other profiles have only a small overlay. A stale tab keeps applying
// deltas after a concurrent edit, as its running worklet has the old base.
export async function openLibrary(key = profileDatabase("catalog")) {
  const scoped = key !== "catalog";
  const revision = "catalog-revision";
  const keys = scoped ? [revision, "catalog", key] : [revision, "catalog"];
  const { initial, version } = await savedTransaction(
    keys,
    "readonly",
    (_, [version, shared, own]) => ({
      initial: openShelf(shared, own, scoped),
      version,
    }),
  );
  let before = initial,
    expected = version,
    stale = false;
  let prior = Promise.resolve();
  function save(next: Uint8Array) {
    const write = prior.then(async () => {
      const saved = await savedTransaction(
        keys,
        "readwrite",
        (area, [current, shared, own]) => {
          const concurrent = stale || current !== expected;
          const result = saveShelf(
            shared,
            own,
            before,
            next,
            scoped,
            concurrent,
          );
          const version = crypto.randomUUID();
          area.put(version, revision);
          area.put(result.shared, "catalog");
          if (result.own) area.put(result.own, key);
          return { version, concurrent };
        },
      );
      stale = saved.concurrent;
      expected = saved.version;
      before = next;
    });
    prior = write.catch(() => {});
    return write;
  }
  return { initial, save };
}
