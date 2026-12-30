/** A selected source is only good for the account or socket that supplied
 * it. The maps never enter IndexedDB. A file present in both may outlive
 * a disconnected browser visit through its own Vault permission. */
export type Source = { read: () => Promise<File> } & (
  { kind: "vault" } | { kind: "desktop"; signal: AbortSignal }
);
type Selected = Source & { file?: File };

export class TemporaryFiles {
  private vault = new Map<string, Selected>();
  private desktop = new Map<string, Selected>();
  private visits = new WeakSet<AbortSignal>();
  private cache = new Set<Selected>();
  private ended: (ids: string[]) => void;
  private limit: number;

  constructor(ended: (ids: string[]) => void, limit = 256 * 1024 * 1024) {
    this.ended = ended;
    this.limit = limit;
  }
  get hasVault() {
    return this.vault.size > 0;
  }
  fromVault(id: string) {
    return this.vault.get(id)?.file;
  }

  remember(id: string, source: Source, file?: File) {
    if (source.kind === "desktop") {
      const signal = source.signal;
      signal.throwIfAborted();
      if (!this.visits.has(signal)) {
        this.visits.add(signal);
        signal.addEventListener("abort", () => this.disconnect(signal), {
          once: true,
        });
      }
    }
    const map = this[source.kind];
    const previous = map.get(id);
    if (previous) {
      this.cache.delete(previous);
      file ??= previous.file;
    }
    const selected = { ...source };
    map.set(id, selected);
    if (file) this.keep(selected, file);
  }
  forgetVault(ids: string[]) {
    for (const id of ids) {
      const source = this.vault.get(id);
      if (!source) continue;
      this.vault.delete(id);
      this.cache.delete(source);
      source.file = undefined;
    }
  }

  private disconnect(signal: AbortSignal) {
    const ids: string[] = [];
    for (const [id, source] of this.desktop) {
      if (source.kind !== "desktop" || source.signal !== signal) continue;
      this.desktop.delete(id);
      this.cache.delete(source);
      source.file = undefined;
      if (!this.vault.has(id)) ids.push(id);
    }
    if (ids.length) this.ended(ids);
  }

  private keep(source: Selected, file: File) {
    source.file = file;
    this.cache.delete(source);
    this.cache.add(source);
    let left = this.limit;
    for (const item of [...this.cache].reverse()) {
      if (!item.file) continue;
      if (item.file.size > left) {
        item.file = undefined;
        this.cache.delete(item);
      } else left -= item.file.size;
    }
  }
  /** A cover never starts a download. The selected audio may be fetched
   * again only through the same grant. */
  async file(id: string, allowDownload: boolean) {
    const vault = this.vault.get(id);
    const desktop = this.desktop.get(id);
    const source = vault?.file ? vault : (desktop ?? vault);
    if (!source) return;
    if (source.file) return source.file;
    if (!allowDownload) return;
    const file = await source.read();
    if (this[source.kind].get(id) !== source)
      throw Error("Choose this track again.");
    this.keep(source, file);
    return file;
  }
}
