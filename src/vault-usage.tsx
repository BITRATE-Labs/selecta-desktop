import { useVault } from "./vault-state";
import "./vault-browser.css";

// Rounded down, so a Vault with room left never reads as full.
const gb = (bytes: number) => Math.floor(bytes / 1e8) / 10;

/** "9.8 of 50 GB". Full once sync leaves tracks out, or none would fit. */
export function VaultUsage() {
  const { shelf, skipped } = useVault();
  const usage = shelf?.usage;
  if (!usage) return null;
  const { usedBytes, limitBytes } = usage;
  const full =
    limitBytes - usedBytes < 64 * 1024 ** 2 ||
    skipped.some((row) => row.reason === "full");
  return (
    <small className={"vaultUsage" + (full ? " bad" : "")}>
      {full && "Vault full · "}
      {gb(usedBytes)} of {gb(limitBytes)} GB
    </small>
  );
}
