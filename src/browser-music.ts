export const browserMusic = globalThis as typeof globalThis & {
  selectaVault?: () => void;
  selectaFiles?: () => void;
};
