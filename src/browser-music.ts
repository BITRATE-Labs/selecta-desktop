export const browserMusic = globalThis as typeof globalThis & {
  selectaRecorder?: import("react").ComponentType;
  selectaMidi?: import("react").ComponentType<{ close: () => void }>;
  selectaVault?: () => void;
  selectaFiles?: () => void;
};
