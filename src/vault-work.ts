// The account plan records intent. Presence comes from the exact file IDs
// returned by the Vault and from a fresh look at this computer each run.
import type { Library, Song } from "./api";
import type { Folder, Stored, Usage } from "./selecta-data";
import type { Moves } from "./selecta-vault";
import {
  checkpoint,
  transferLabel,
  type Skip,
  type Batch,
  type FileBatch,
} from "./sync-pause.ts";

export type Plan = {
  whole: boolean;
  paused: boolean;
  /** Also sync long recordings. */
  long: boolean;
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
  long: false,
  uploads: [],
  downloads: [],
  playlists: [],
};
export const pending = (p: Plan) =>
  p.whole || !!(p.uploads.length + p.downloads.length + p.playlists.length);

export function checking(plan: Plan) {
  if (plan.whole) return "Checking whole library…";
  const count = plan.playlists.length;
  if (!count) return "Checking Vault…";
  return count === 1
    ? "Checking playlist…"
    : "Checking " + count + " playlists…";
}

export type Shelf = { folders: Folder[]; complete: boolean; usage?: Usage };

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
/** The desktop leaves these out of a sync by the same rule. */
export const long = (t: Song) => Number(t.meta?.TotalTime) > 20 * 60;

type Work = {
  signal: AbortSignal;
  message: (text: string) => void;
  read: () => Promise<Library>;
  list: () => Promise<Shelf>;
  resolve: (id: string) => Promise<string>;
  change: (edit: PlanEdit) => Promise<void>;
  transfer: (job: FileBatch, batch: Batch) => Promise<Moves>;
  lists: (lib: Library) => { key: string; ids: string[] }[];
  /** What a playlist left out, and whether any file went up with it. */
  follow: (
    keys: string[],
    folders: Folder[],
  ) => Promise<{ skipped: Skip[]; uploaded: boolean }>;
  /** Everything left out of this look, once it is complete. */
  skipped: (rows: Skip[]) => void;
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
  const missing: Skip[] = [];
  const already = owns(shelf);
  const wanted = new Set(plan.uploads);
  const tracks = candidates(lib).filter((t) => plan.whole || wanted.has(t.id));
  const ids = new Set<string>();
  for (const [i, t] of tracks.entries()) {
    work.signal.throwIfAborted();
    let id = t.id;
    if (!exact.test(id)) {
      await checkpoint(work.signal);
      if (i % 10 === 0)
        message("Checking files · " + (i + 1) + " of " + tracks.length);
      id = await work.resolve(id).catch(() => "");
    }
    if (!exact.test(id)) {
      const name = [t.artist, t.title].filter(Boolean).join(" - ");
      missing.push({ id: t.id, name, reason: "missing" });
      continue;
    }
    if (!already.has(id)) ids.add(id);
  }
  return { already, ids, missing };
}

async function syncPlaylists(
  plan: Plan,
  work: Work,
  lib: Library,
  shelf: Shelf,
) {
  const chosen = new Set(plan.playlists);
  const lists = work.lists(lib).filter((l) => plan.whole || chosen.has(l.key));
  if (!lists.length) return;
  work.message("Syncing playlists…");
  return work.follow(
    lists.map((l) => l.key),
    shelf.folders,
  );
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
  await checkpoint(signal);
  message(checking(plan));
  let shelf = await work.list();
  await checkpoint(signal);
  let failed = 0,
    missing = 0,
    moved = false;
  // Exact files that went up, and entries that came down.
  const arrived = new Set<string>();
  const skipped = new Map<string, Skip>();
  const skip = (rows: Skip[] = []) => {
    for (const row of rows) skipped.set(row.id, row);
  };
  const transfer = async (job: FileBatch, batch: Batch) => {
    await checkpoint(signal);
    message(transferLabel(batch));
    const state = await work.transfer(job, batch);
    await checkpoint(signal);
    if (state.transfers.some((t) => t.step === "stopped"))
      throw new Error("Sync stopped");
    failed += state.transfers.filter((t) => t.step === "failed").length;
    for (const t of state.transfers) if (t.step === "done") arrived.add(t.key);
    moved ||= arrived.size > 0;
    skip(state.skipped);
  };
  async function downloadFiles() {
    const byEntry = new Map<string, Stored>();
    for (const f of shelf.folders)
      for (const row of f.entries) byEntry.set(row.entry, row);
    const entries = plan.downloads.filter(
      (key) => byEntry.has(key) && !byEntry.get(key)!.here,
    );
    if (entries.length) {
      await transfer(
        { op: "get", entries },
        {
          up: false,
          number: 1,
          total: 1,
          candidates: entries.length,
        },
      );
    }
    const downloaded = plan.downloads.filter(
      (key) => arrived.has(key) || byEntry.get(key)?.here,
    );
    if (downloaded.length) await work.change({ downloaded });
    missing += plan.downloads.filter((key) => !byEntry.has(key)).length;
  }
  async function uploadFiles(lib: Library) {
    const {
      ids,
      already,
      missing: unresolved,
    } = await resolveUploads(plan, work, lib, shelf);
    await checkpoint(signal);
    missing += unresolved.length;
    skip(unresolved);
    const send = [...ids];
    // Bound the queue and its progress reports for a large collection.
    const limit = 500;
    for (let i = 0; i < send.length; i += limit) {
      await transfer(
        { op: "keep", ids: send.slice(i, i + limit) },
        {
          up: true,
          number: i / limit + 1,
          total: Math.ceil(send.length / limit),
          candidates: send.length,
        },
      );
    }
    const uploaded = plan.uploads.filter(
      (id) => already.has(id) || arrived.has(id),
    );
    if (uploaded.length) await work.change({ uploaded });
  }
  if (plan.downloads.length) await downloadFiles();
  await checkpoint(signal);
  if (plan.whole || plan.uploads.length || plan.playlists.length) {
    const lib = await work.read();
    await checkpoint(signal);
    if (plan.whole || plan.uploads.length) await uploadFiles(lib);
    await checkpoint(signal);
    const lists = await syncPlaylists(plan, work, lib, shelf);
    skip(lists?.skipped);
    moved ||= !!lists?.uploaded;
  }
  await checkpoint(signal);
  if (moved) {
    // Friend sharing and the open window work from this list.
    message("Checking Vault…");
    shelf = await work.list();
    await checkpoint(signal);
  }
  work.skipped([...skipped.values()]);
  reportProblems(failed, missing, shelf);
}
