import { useEffect, useState } from "react";
import { vaultProgress, type Progress, type useVault } from "./vault-state";

type Cloud = ReturnType<typeof useVault>;
type Reading = Pick<Cloud, "member" | "batch"> & { data: Progress };

// One lightweight request for visible views. The main sync call normally
// stays pending for a whole batch, even while individual files finish.
let pending:
  | (Pick<Reading, "member" | "batch"> & { result: Promise<Progress> })
  | undefined;
function sample(member: string, batch: Cloud["batch"]) {
  if (pending?.member === member && pending.batch === batch)
    return pending.result;
  const result = vaultProgress(member).finally(() => {
    if (pending?.result === result) pending = undefined;
  });
  pending = { member, batch, result };
  return result;
}

export function useVaultProgress({ member, batch }: Cloud, busy: boolean) {
  const [reading, set] = useState<Reading>();
  useEffect(() => {
    if (!member || !busy) return;
    let active = true,
      timer: number;
    const read = () =>
      void sample(member, batch)
        .then(
          (data) => {
            if (active) set({ member, batch, data });
          },
          () => {
            if (active) set(undefined);
          },
        )
        .finally(() => {
          if (active) timer = window.setTimeout(read, 550);
        });
    // Short batches report their final state before an extra request is useful.
    timer = window.setTimeout(read, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [member, batch, busy]);
  return busy &&
    member &&
    reading?.member === member &&
    reading.batch === batch &&
    reading.data.running
    ? reading.data
    : undefined;
}
