import { send } from "./api";
import type { harness } from "./trial";
import { now } from "./transport-view";

export async function graphics() {
  const worker = new Worker(new URL("./pressure-worker.ts", import.meta.url), {
    type: "module",
  });
  const load: Record<string, unknown> = {};
  let ready = false;
  const online = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(Error("Graphics worker not available")),
      6000,
    );
    worker.onmessage = (event) => {
      if (event.data.ready) {
        clearTimeout(timeout);
        ready = true;
        resolve();
      } else Object.assign(load, event.data);
    };
    worker.onerror = () => {
      clearTimeout(timeout);
      if (!ready) reject(Error("Could not start graphics workload"));
      load.failed = true;
    };
  });
  await online;
  return async () => {
    worker.postMessage("done");
    const until = performance.now() + 2000;
    while (!load.draws && performance.now() < until)
      await new Promise((r) => setTimeout(r, 10));
    worker.terminate();
    if (!load.draws || load.failed)
      throw Error("Graphics workload interrupted");
    return load;
  };
}

export async function searchWhilePlaying(
  h: typeof harness,
  notes: Record<string, unknown>,
) {
  const start = now();
  const index = await send<{ items: number; lists: number }>("xml", {
    method: "native",
  });
  if (index.items !== 18539 || index.lists !== 581)
    throw Error("Synthetic collection incomplete");
  const pane = document.querySelector<HTMLElement>('[data-pane="0"]')!;
  pane.querySelector<HTMLButtonElement>('button[data-source="all"]')!.click();
  const count = () => Number(pane.querySelector(".rowCount")?.textContent);
  await h.wait(() => count() >= 18539, "collection visible", 32000);
  const renderMs = now() - start;
  const search = pane.querySelector<HTMLInputElement>('[aria-label="Search"]')!;
  const values = [
    "Signal 15002",
    "Signal 08004",
    "Signal 02106",
    "Signal 01207",
  ];
  const times = [];
  const frame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  for (let k = 0; k < 24; k++) {
    const word = k % 2 ? "" : values[(k / 2) % values.length];
    const at = now();
    h.input(search, word);
    await frame();
    if (word ? count() !== 1 : count() < 18539)
      await h.wait(
        () => (word ? count() === 1 : count() >= 18539),
        "filter completion",
      );
    await frame();
    times.push(now() - at);
    await h.sleep(84);
  }
  const sorts: number[] = [];
  const column = (name: string) =>
    pane.querySelector<HTMLButtonElement>('[data-id="sort-' + name + '"]')!;
  for (const field of ["plays", "key", "title"]) {
    const t = now();
    column(field).click();
    await frame();
    await h.wait(
      () =>
        pane.getAttribute("aria-busy") === "false" &&
        column(field).dataset.sort !== "none",
      "finish " + field,
    );
    sorts.push(now() - t);
    if (
      field === "plays" &&
      pane.querySelector<HTMLElement>(".song")?.dataset.track !== "rb:18539"
    )
      throw Error("Wrong DJ play order");
  }
  notes.browser = {
    records: index.items,
    lists: index.lists,
    renderMs,
    times,
    sorts,
  };
}
