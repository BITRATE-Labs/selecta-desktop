export const browserMusic = globalThis as typeof globalThis & {
  selectaMidi?: import("react").ComponentType<{ close: () => void }>;
  selectaVault?: () => void;
  selectaFiles?: () => void;
};
