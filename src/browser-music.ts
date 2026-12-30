export const browserMusic = globalThis as typeof globalThis & {
  selectaRecorder?: import("react").ComponentType;
  selectaMidi?: import("react").ComponentType<{ close: () => void }>;
  selectaService?: (source: "selecta" | "beatport") => void;
  selectaVaultAvailable?: boolean;
  selectaCloudPane?: import("react").ComponentType<{ close: () => void }>;
  selectaComputer?: () => void;
  selectaFiles?: () => void;
};

// The desk can ask about one credited file without accessing browser credentials.
type CloudJob = {
  fileForReview: (id: string) => string | undefined;
  readSources: (fileId: string) => Promise<unknown>;
  active: boolean;
  paused: boolean;
  status: string;
  problem: string;
  setPaused: (paused: boolean) => Promise<void>;
  resume: () => Promise<void>;
};
const listeners = new Set<() => void>();
let job: CloudJob | undefined;
export const browserVault = {
  read: () => job,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  change(state?: CloudJob) {
    job = state;
    for (const update of listeners) update();
  },
};
