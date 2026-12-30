import {
  CloudError,
  type libraryRequest,
  type Account,
  type Entry,
} from "./vault-account.ts";
import type { Ask } from "./cloud-playlists.ts";

type Preparation = Record<string, unknown>;
type Saved = {
  fileSha: string;
  revision: number;
  preparation: Preparation | null;
};
type Copy = { entryId: string; fileSha: string };

function verified(row: Saved | null, id: string) {
  if (
    !row ||
    row.fileSha !== id ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    (row.revision === 0 ? row.preparation !== null : !row.preparation)
  ) {
    throw Error("This Vault copy no longer matches. Refresh your tracks.");
  }
  return row;
}

export class CloudPreparation {
  private account: Account;
  private send: typeof libraryRequest;
  private ask: Ask;
  private files = new Map<string, Entry>();
  private pending = new Set<string>();
  private conflicts = new Map<string, number>();
  private nextLoad = new Set<string>();
  private versions = new Map<string, number>();
  constructor(account: Account, ask: Ask, send: typeof libraryRequest) {
    this.send = send;
    this.account = account;
    this.ask = ask;
  }
  index(files: Map<string, Entry>) {
    this.files = files;
    for (const id of this.versions.keys()) {
      if (!files.has(id) && !this.pending.has(id)) this.versions.delete(id);
    }
  }
  collect(ids: string[]) {
    if (this.account.sync !== "edit") return;
    for (const id of ids) this.pending.add(id);
  }
  get busy() {
    return this.pending.size > 0;
  }
  get blocked() {
    return [...this.conflicts.keys()].map((id) => ({
      id,
      name: this.files.get(id)?.filename ?? "Track",
    }));
  }
  private copy(id: string): Copy {
    const entry = this.files.get(id);
    if (!entry)
      throw Error("A track with unsaved cues is missing from your Vault.");
    return { entryId: entry.entryId, fileSha: id };
  }
  private async read(copy: Copy) {
    const [row] = await this.send<(Saved | null)[]>(
      this.account,
      "preparation",
      { copies: [copy] },
    );
    return verified(row, copy.fileSha);
  }
  private current(id: string) {
    return this.ask<Preparation | null>({
      cmd: "cloud",
      action: "prepared",
      id,
    });
  }
  // Start the independent metadata read alongside the audio download. The
  // decoder supplies the length, so an invalid marker never reaches a deck.
  loading(id: string, report: (e: unknown) => void) {
    if (!this.files.has(id) || this.pending.has(id)) return;
    const copy = this.copy(id);
    const read = this.read(copy).then(
      (row) => ({ row }),
      (error: unknown) => ({ error }),
    );
    return async (length: number) => {
      // A slow metadata lookup must not hold a ready deck behind the
      // network timeout. A late result never changes an active track.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          read,
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), 200);
          }),
        ]);
        if (!result) {
          this.nextLoad.add(id);
          report(
            Error(
              "Cloud cues took too long. Using this tab’s cues until the next load.",
            ),
          );
          return;
        }
        if ("error" in result) throw result.error;
        const { row } = result;
        const stale = () =>
          this.pending.has(id) ||
          row.revision < (this.versions.get(id) ?? 0) ||
          this.files.get(id)?.entryId !== copy.entryId;
        if (stale()) return;
        const expected = await this.current(id);
        if (!expected || stale()) return;
        if (
          row.preparation &&
          (this.versions.get(id) !== row.revision || this.nextLoad.has(id))
        ) {
          const applied = await this.ask<boolean | null>({
            cmd: "cloud",
            action: "prepare",
            id,
            expected,
            length,
            preparation: row.preparation,
          });
          if (!applied || stale()) return;
        }
        this.nextLoad.delete(id);
        this.versions.set(id, row.revision);
      } catch (error) {
        report(error);
      } finally {
        clearTimeout(timer);
      }
    };
  }
  private async save(
    id: string,
    expectedRevision: number,
    preparation: Preparation,
  ) {
    const receipt = await this.send<{ fileSha: string; revision: number }>(
      this.account,
      "save-preparation",
      { copy: this.copy(id), expectedRevision, preparation },
    );
    if (receipt.fileSha !== id || receipt.revision !== expectedRevision + 1)
      throw Error("Couldn’t confirm the cue changes.");
    this.versions.set(id, receipt.revision);
    this.pending.delete(id);
    this.conflicts.delete(id);
    this.nextLoad.delete(id);
  }
  async flush() {
    for (const id of this.pending) {
      if (this.conflicts.has(id)) continue;
      const current = await this.current(id);
      if (!current) {
        // A fresh file import may have replaced a temporary Vault row.
        this.pending.delete(id);
        continue;
      }
      const revision = this.versions.get(id);
      if (revision !== undefined && !this.nextLoad.has(id)) {
        try {
          await this.save(id, revision, current);
          continue;
        } catch (e) {
          if (!(e instanceof CloudError) || e.status !== 409) throw e;
        }
      }
      const saved = await this.read(this.copy(id));
      if (!saved.revision) await this.save(id, 0, current);
      else this.conflicts.set(id, saved.revision);
    }
  }
  async resolve(id: string, keepLocal: boolean) {
    const version = this.conflicts.get(id);
    if (version === undefined) return;
    if (keepLocal) {
      const current = await this.current(id);
      if (!current)
        throw Error("Open this Vault track again to sync its cues.");
      try {
        await this.save(id, version, current);
      } catch (e) {
        if (e instanceof CloudError && e.status === 409) {
          this.conflicts.set(id, (await this.read(this.copy(id))).revision);
        }
        throw e;
      }
      return;
    }
    // Do not change a running deck. Apply the cloud version on reload.
    this.pending.delete(id);
    this.conflicts.delete(id);
    this.nextLoad.add(id);
  }
}
