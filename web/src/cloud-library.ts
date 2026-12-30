import { attachCloud, cloudDesk, forgetVault, indexVault } from "./music";
import { connectFriends, pauseFriends } from "../../src/friend-client";
import { browserFriends } from "./borrowed";
import {
  download,
  libraryRequest,
  signedIn,
  type Account,
  type Entry,
  type Page,
} from "./vault-account.ts";
import { indexRow, vaultIndex } from "./cloud-index.ts";
import { CloudPlaylists, type ListChange } from "./cloud-playlists.ts";
import { CloudPreparation } from "./cloud-preparation.ts";
import { browserVault } from "../../src/browser-music";

type Changes = { lists: ListChange[]; tracks: string[] };
type Resolve = { kind: "track" | "playlist"; key: string; keep: boolean };
const readEvery = 30_000;
const scanEvery = 5 * 60_000;

let active: CloudLibrary | undefined;
export const currentCloud = () => active;

export function mountCloud(account: Account) {
  stopCloud();
  if (account.friends)
    connectFriends(browserFriends(account), account.friends === "edit");
  if (!account.sync) return;
  const library = new CloudLibrary(account);
  active = library;
  library.start();
}
export function stopCloud() {
  connectFriends();
  active?.stop();
  active = undefined;
}

export class CloudLibrary {
  private account: Account;
  private lists: CloudPlaylists;
  private timing: CloudPreparation;
  private listeners = new Set<() => void>();
  private timer?: number;
  private working = false;
  private configured = false;
  private attention = false;
  private pending = false;
  private files = new Map<string, Entry>();
  private nextScan = 0;
  private nextRead = 0;
  private version = 0;
  private resolution?: Resolve;
  private progress = "";
  private problem = "";
  paused = false;
  constructor(account: Account) {
    this.account = account;
    const send: typeof libraryRequest = (owner, action, args) => {
      this.check();
      return libraryRequest(owner, action, args);
    };
    this.lists = new CloudPlaylists(account, this.ask, send);
    this.timing = new CloudPreparation(account, this.ask, send);
  }
  get conflicts() {
    return { lists: this.lists.blocked, tracks: this.timing.blocked };
  }
  get count() {
    return { files: this.files.size, lists: this.lists.count };
  }
  get unsaved() {
    return this.pending || this.lists.busy || this.timing.busy;
  }
  get busy() {
    return this.working;
  }
  get message() {
    if (signedIn() !== this.account)
      return "Your sign-in expired. Close these decks to reconnect.";
    if (this.problem) return this.problem;
    if (this.paused)
      return this.unsaved ? "Paused with changes in this tab." : "Sync paused.";
    if (this.progress) return this.progress;
    if (this.lists.blocked.length || this.timing.blocked.length)
      return "Review changes from another device.";
    if (this.unsaved) return "Waiting to sync changes…";
    return this.account.sync === "edit" ? "Up to date" : "Read only";
  }
  revision = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify() {
    this.version++;
    if (active === this)
      browserVault.change({
        fileForReview: this.fileForReview,
        readSources: this.readSources,
        active: this.working || (this.unsaved && !this.paused),
        paused: this.paused,
        status: this.message,
        problem: this.problem,
        setPaused: async (pause) => {
          if (this.valid() && this.paused !== pause) this.pause();
        },
        resume: async () => {
          if (this.valid() && this.paused) this.pause();
        },
      });
    this.listeners.forEach((fn) => fn());
  }
  private valid = () => active === this && signedIn() === this.account;
  private fileForReview = (id: string) => {
    const copy = this.valid() && this.files.get(id);
    return copy && copy.credit ? copy.fileId : undefined;
  };
  private readSources = (fileId: string) =>
    libraryRequest<unknown>(this.account, "sources", { fileId });
  private ask = <T>(req: Record<string, unknown>) => {
    if (!this.valid())
      return Promise.reject<T>(Error("Sign in to Selecta again."));
    return cloudDesk<T>(req);
  };
  private check() {
    if (!this.valid() || this.paused) throw Error("Sync paused.");
  }
  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (this.valid() && !this.paused)
      this.timer = window.setTimeout(() => void this.work(), ms);
  }
  private report = (error: unknown) => {
    if (active !== this) return;
    this.problem =
      error instanceof Error && error.name !== "TypeError"
        ? error.message
        : "Couldn’t sync with Selecta. Your changes are still in this tab.";
    this.notify();
  };
  private wake = () => {
    if (
      document.visibilityState === "visible" &&
      (this.unsaved || Date.now() >= this.nextRead)
    )
      this.schedule(0);
  };
  start() {
    attachCloud({
      has: (id) => this.valid() && this.files.has(id),
      loading: (id) =>
        this.paused ? undefined : this.timing.loading(id, this.report),
      edited: () => {
        if (this.account.sync !== "edit" || !this.valid()) return;
        this.pending = true;
        this.notify();
        this.schedule(450);
      },
    });
    document.addEventListener("visibilitychange", this.wake);
    window.addEventListener("online", this.wake);
    this.schedule(0);
  }
  stop() {
    browserVault.change();
    clearTimeout(this.timer);
    document.removeEventListener("visibilitychange", this.wake);
    window.removeEventListener("online", this.wake);
    attachCloud(undefined);
  }
  pause() {
    this.paused = !this.paused;
    pauseFriends(this.paused);
    this.notify();
    if (this.paused) clearTimeout(this.timer);
    else this.refresh();
  }
  refresh() {
    this.attention = true;
    this.schedule(0);
  }
  resolve(choice: Resolve) {
    if (this.working || this.paused) return;
    this.resolution = choice;
    this.schedule(0);
  }
  private describe(message: string) {
    if (this.progress === message) return;
    this.progress = message;
    this.notify();
  }
  private async scan() {
    this.describe("Checking your Vault…");
    const files = await vaultIndex(
      (args) => {
        this.check();
        return libraryRequest<Page>(this.account, "list", args);
      },
      (n) => this.describe("Checking your Vault · " + n + " tracks"),
    );
    this.check();
    const additions = [...files.values()].filter((entry) => {
      const old = this.files.get(entry.fileSha);
      return !old || old.entryId !== entry.entryId;
    });
    for (let i = 0; i < additions.length; i += 64) {
      this.check();
      await indexVault(
        additions.slice(i, i + 64).map((entry) => ({
          row: indexRow(entry),
          read: () => download(this.account, entry),
        })),
      );
    }
    this.check();
    await forgetVault([...this.files.keys()].filter((id) => !files.has(id)));
    this.files = files;
    this.timing.index(files);
    this.lists.index(files);
    this.nextScan = Date.now() + scanEvery;
  }
  private async saveEdits() {
    if (this.account.sync !== "edit") return;
    this.pending = false;
    const changes = await this.ask<Changes>({
      cmd: "cloud",
      action: "changes",
    });
    this.lists.collect(changes.lists);
    this.timing.collect(changes.tracks);
    this.check();
    const choice = this.resolution;
    this.resolution = undefined;
    if (choice?.kind === "playlist")
      await this.lists.resolveConflict(choice.key, choice.keep);
    if (choice?.kind === "track")
      await this.timing.resolve(choice.key, choice.keep);
    if (!this.timing.busy && !this.lists.busy) return;
    this.describe("Saving changes…");
    await this.timing.flush();
    this.check();
    await this.lists.flush();
  }
  private async work() {
    if (!this.valid() || this.working || this.paused) return;
    this.working = true;
    const now = Date.now();
    const manual = this.attention;
    this.attention = false;
    const visible = document.visibilityState === "visible";
    try {
      if (manual || visible || this.unsaved) this.problem = "";
      if (!this.configured) {
        await this.ask({
          cmd: "cloud",
          action: "configure",
          edit: this.account.sync === "edit",
        });
        this.configured = true;
      }
      if (!this.nextScan || manual || (visible && now >= this.nextScan))
        await this.scan();
      this.check();
      if (
        this.unsaved ||
        this.resolution ||
        manual ||
        (visible && now >= this.nextRead)
      )
        await this.saveEdits();
      this.check();
      if (manual || (visible && now >= this.nextRead) || !this.nextRead) {
        this.describe("Checking playlists…");
        await this.lists.refresh();
        this.nextRead = Date.now() + readEvery;
      }
    } catch (error) {
      if (!this.paused) this.report(error);
    } finally {
      this.working = false;
      this.progress = "";
      this.notify();
      // Local edits wake the loop immediately. No idle polling of the worklet.
      this.schedule(
        this.attention || this.resolution
          ? 0
          : this.problem
            ? readEvery
            : this.pending
              ? 450
              : document.hidden
                ? readEvery
                : Math.max(500, this.nextRead - Date.now()),
      );
    }
  }
}
