import { profileDatabase } from "../../src/window-storage.ts";
import workerUrl from "./profile-worker.ts?worker&url";

type Pending = {
  resolve: (value?: Uint8Array) => void;
  reject: (error: Error) => void;
};

export async function connectLibrary() {
  const worker = new Worker(workerUrl, { type: "module" });
  const pending = new Map<number, Pending>();
  let serial = 0;
  let stopped = false;
  const close = () => {
    stopped = true;
    worker.terminate();
    for (const job of pending.values())
      job.reject(Error("Library storage stopped."));
    pending.clear();
  };
  worker.onerror = worker.onmessageerror = close;
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) job?.reject(Error(data.error));
    else job?.resolve(data.initial);
  };

  function send(request: string | Uint8Array) {
    return new Promise<Uint8Array | undefined>((resolve, reject) => {
      if (stopped) throw Error("Library storage stopped.");
      const id = ++serial;
      worker.postMessage(
        { id, request },
        typeof request === "string" ? [] : [request.buffer],
      );
      pending.set(id, { resolve, reject });
    });
  }
  try {
    const initial = await send(profileDatabase("catalog"));
    return {
      initial,
      close,
      save: async (data: Uint8Array) => {
        await send(data);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
