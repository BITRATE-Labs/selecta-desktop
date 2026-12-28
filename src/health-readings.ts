import type { Health } from "./desk-snapshot.ts";

type Numbers = Health["numbers"];

// Only the first processor comparison needs an early second reading. Keep
// requests serial so a slow machine never builds up a queue of process scans.
export function watchReadings(
  request: () => Promise<{ health: Health } | null>,
  show: (numbers: Numbers | null) => void,
) {
  let open = true;
  let first = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function read() {
    const report = await request().catch(() => null);
    if (!open) return;
    const numbers = report?.health?.numbers ?? null;
    show(numbers);
    if (!numbers) return;
    timer = setTimeout(read, first && numbers.selecta_sampling ? 500 : 1000);
    first = false;
  }
  void read();
  return () => {
    open = false;
    clearTimeout(timer);
  };
}
