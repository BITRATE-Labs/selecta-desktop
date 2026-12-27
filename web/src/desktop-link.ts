import type { Audio, List, Page, Pick, Update } from "./desktop-worker.ts";

type Task = {
  request: List | Pick;
  resolve: (value: Page | Audio) => void;
  reject: (reason: Error) => void;
};
type View = {
  ready: boolean;
  label?: string;
  percent?: number;
  ended?: string;
};

/** A visit survives hiding the picker. Its Worker and pending reads are
 * discarded together on disconnect, including a read that races a later visit. */
export class DesktopLink {
  private worker: Worker;
  private state: View = { ready: false };
  private status = this.state;
  private queue: Task[] = [];
  private listeners = new Set<() => void>();
  private controller = new AbortController();
  readonly signal = this.controller.signal;

  constructor(worker: Worker, module: WebAssembly.Module, code: string) {
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<Update>) => this.receive(data);
    worker.onerror = () => this.close("The connection stopped. Try again.");
    worker.postMessage({ op: "open", module, code });
  }
  snapshot = () => this.state;
  // Download progress changes the footer, not every selectable row.
  connection = () => this.status;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private change(state: View) {
    const status = this.status;
    if (
      state.ready !== status.ready ||
      state.label !== status.label ||
      state.ended !== status.ended
    ) {
      this.status = state;
    } else if (state.percent === this.state.percent) {
      return;
    }
    this.state = state;
    this.listeners.forEach((fn) => fn());
  }
  close(message = "Disconnected.") {
    if (this.signal.aborted) return;
    this.controller.abort();
    this.worker.terminate();
    for (const task of this.queue.splice(0)) task.reject(Error(message));
    this.change({ ready: false, ended: message });
  }
  private receive(update: Update) {
    if (this.signal.aborted) return;
    switch (update.op) {
      case "waiting":
        return this.change({ ready: false, label: update.label });
      case "ready":
        return this.change({ ready: true });
      case "ended":
        return this.close(update.message);
      case "progress":
        return this.change({ ready: true, percent: update.percent });
    }
    const task = this.queue.shift();
    if (!task) return this.close("Unexpected reply.");
    if (update.op === "error") task.reject(Error(update.message));
    else if ((task.request.op === "list") !== (update.op === "list"))
      task.reject(Error("Unexpected reply."));
    else task.resolve(update);
    this.change({ ready: true });
    if (this.queue.length) this.worker.postMessage(this.queue[0].request);
  }
  private read(request: List | Pick) {
    return new Promise<Page | Audio>((resolve, reject) => {
      if (!this.state.ready || this.signal.aborted)
        return reject(Error("Reconnect your computer."));
      if (this.queue.length >= 4)
        return reject(Error("Wait for a track to finish loading."));
      this.queue.push({ request, resolve, reject });
      if (this.queue.length === 1) this.worker.postMessage(request);
    });
  }
  list(query: string, offset = 0) {
    return this.read({ op: "list", query, offset }) as Promise<Page>;
  }
  async track(pick: Pick, title: string, expected?: string) {
    const result = (await this.read(pick)) as Audio;
    if (this.signal.aborted || (expected && expected !== result.id))
      throw Error("Select this track again.");
    const name =
      (title || "Track").replace(/[\\/]/g, "_") + "." + result.extension;
    return { id: result.id, file: new File([result.bytes], name) };
  }
}
