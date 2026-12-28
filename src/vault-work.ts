// The account plan records intent. Presence comes from the exact file IDs
// returned by the Vault and from a fresh look at this computer each run.
import type { Library, Song } from "./api";
import type { Folder, Stored } from "./selecta-data";
import type { Moves } from "./selecta-vault";

export type Plan = {
  whole: boolean;
  paused: boolean;
  uploads: string[];
  downloads: string[];
  playlists: string[];
};
export type PlanEdit = Partial<Plan> & {
  uploaded?: string[];
  downloaded?: string[];
  unfollow?: string[];
  clear?: boolean;
};
export const emptyPlan: Plan = {
  whole: false,
  paused: false,
  uploads: [],
  downloads: [],
  playlists: [],
};
export const pending = (p: Plan) =>
  p.whole || !!(p.uploads.length + p.downloads.length + p.playlists.length);

export type Shelf = { folders: Folder[]; complete: boolean };

const exact = /^(?!0{64})[a-f0-9]{64}$/;
const local = (t: Song) =>
  !t.unavailable &&
  !t.remote &&
  !t.away &&
  !t.privateList &&
  !t.privateTrack &&
  !t.inheritedLock;
export function candidates(lib: Library) {
  const bundled = new Set([...(lib.demos ?? []), ...(lib.practice ?? [])]);
  return lib.songs.filter(
    (t) => local(t) && !bundled.has(t.id) && !t.id.startsWith("ref:"),
  );
}

type Work = {
  signal: AbortSignal;
  message: (text: string) => void;
  read: () => Promise<Library>;
  list: () => Promise<Shelf>;
  resolve: (id: string) => Promise<string>;
  change: (edit: PlanEdit) => Promise<void>;
  transfer: (
    job: { op: "get"; entries: string[] } | { op: "keep"; ids: string[] },
  ) => Promise<Moves>;
  lists: (lib: Library) => { key: string; ids: string[] }[];
  follow: (keys: string[]) => Promise<void>;
};
const owns = (shelf: Shelf) =>
  new Set(
    shelf.folders.flatMap((f) =>
      f.owner == null ? f.entries.map((row) => row.id) : [],
    ),
  );

async function resolveUploads(
  plan: Plan,
  work: Work,
  lib: Library,
  shelf: Shelf,
) {
  const { message } = work;
  let missing = 0;
  const already = owns(shelf);
  const wanted = new Set(plan.uploads);
  const tracks = candidates(lib).filter((t) => plan.whole || wanted.has(t.id));
  const ids = new Set<string>();
  for (const [i, t] of tracks.entries()) {
    work.signal.throwIfAborted();
    if (!exact.test(t.id) && i % 10 === 0)
      message("Checking files · " + (i + 1) + " of " + tracks.length);
    const id = exact.test(t.id)
      ? t.id
      : await work.resolve(t.id).catch(() => "");
    if (!exact.test(id)) {
      missing++;
      continue;
    }
    if (!already.has(id)) ids.add(id);
  }
  return { wanted, ids, missing };
}

async function syncPlaylists(plan: Plan, work: Work, lib: Library) {
  const chosen = new Set(plan.playlists);
  const lists = work.lists(lib).filter((l) => plan.whole || chosen.has(l.key));
  if (lists.length) {
    work.message("Syncing playlists…");
    await work.follow(lists.map((l) => l.key));
  }
}

function reportProblems(failed: number, missing: number, shelf: Shelf) {
  if (failed)
    throw new Error(
      failed +
        " transfer" +
        (failed === 1 ? "" : "s") +
        " failed. Open Vault for details.",
    );
  if (missing)
    throw new Error(missing + " unavailable. Sync will check again.");
  if (!shelf.complete)
    throw new Error(
      "Vault returned a partial list. Refresh to check the remaining files.",
    );
}

/** Reconcile new files and requested downloads without mirroring deletions.
 * No missing local file, stale entry, or interrupted transfer is a deletion. */
export async function reconcile(plan: Plan, work: Work) {
  if (plan.paused || !pending(plan)) return;
  const { signal, message } = work;
  const check = () => signal.throwIfAborted();
  check();
  message("Checking Vault…");
  let shelf = await work.list();
  check();
  let failed = 0,
    missing = 0;
  const transfer = async (job: Parameters<Work["transfer"]>[0]) => {
    check();
    const state = await work.transfer(job);
    check();
    if (state.transfers.some((t) => t.step === "stopped"))
      throw new Error("Sync stopped");
    failed += state.transfers.filter((t) => t.step === "failed").length;
    shelf = await work.list();
    check();
  };
  async function downloadFiles() {
    const byEntry = new Map<string, Stored>();
    for (const f of shelf.folders)
      for (const row of f.entries) byEntry.set(row.entry, row);
    const entries = plan.downloads.filter(
      (key) => byEntry.has(key) && !byEntry.get(key)!.here,
    );
    if (entries.length) {
      message("Downloading from Vault…");
      await transfer({ op: "get", entries });
    }
    const here = new Set(
      shelf.folders.flatMap((f) =>
        f.entries.filter((t) => t.here).map((t) => t.entry),
      ),
    );
    const downloaded = plan.downloads.filter((key) => here.has(key));
    if (downloaded.length) await work.change({ downloaded });
    missing += plan.downloads.filter((key) => !byEntry.has(key)).length;
  }
  async function uploadFiles(lib: Library) {
    const {
      ids,
      wanted,
      missing: unresolved,
    } = await resolveUploads(plan, work, lib, shelf);
    missing += unresolved;
    const send = [...ids];
    // Bound the queue and its progress reports for a large collection.
    for (let i = 0; i < send.length; i += 500) {
      message("Uploading to Vault · " + (i + 1) + " of " + send.length);
      await transfer({ op: "keep", ids: send.slice(i, i + 500) });
    }
    const present = owns(shelf);
    const uploaded = plan.uploads.filter((id) => present.has(id));
    if (uploaded.length) await work.change({ uploaded });
    missing += plan.uploads.length - uploaded.length;
    for (const id of ids) if (!wanted.has(id) && !present.has(id)) missing++;
  }
  if (plan.downloads.length) await downloadFiles();
  check();
  if (plan.whole || plan.uploads.length || plan.playlists.length) {
    const lib = await work.read();
    check();
    if (plan.whole || plan.uploads.length) await uploadFiles(lib);
    check();
    await syncPlaylists(plan, work, lib);
  }
  check();
  reportProblems(failed, missing, shelf);
}
