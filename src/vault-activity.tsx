import { memo, useSyncExternalStore } from "react";
import { browserVault } from "./browser-music";
import { hint } from "./deck-hints";
import { Icon } from "./icons";
import { openVault } from "./selecta-account";
import { useSync } from "./selecta-sync";
import { resumeVaultSync, setVaultPaused, useVault } from "./vault-state";
import { pending } from "./vault-work";
import { transferLabel } from "./sync-pause";
import { useVaultProgress } from "./vault-progress";
import "./vault-activity.css";

export function useVaultWork(open = false) {
  const browser = useSyncExternalStore(
    browserVault.subscribe,
    browserVault.read,
  );
  const vault = useVault();
  const { member, plan, sessionPaused } = vault;
  const sync = useSync();
  const checking = sync.running || (vault.working && !plan.paused);
  const enrolled = vault.planReady && pending(plan);
  const savedPause = vault.planReady && plan.paused;
  const active = !!member && ((!sessionPaused && checking) || !!vault.fetching);
  const transfer = useVaultProgress(
    vault,
    open &&
      active &&
      !!vault.batch &&
      !vault.reporting &&
      !savedPause &&
      !sessionPaused,
  );
  let status = "";
  if (member) {
    if (sessionPaused) status = "Sync paused";
    else if (vault.fetching) status = "Downloading from Vault…";
    else if (savedPause) status = "Paused in Vault";
    else if (transfer && vault.batch)
      status = transferLabel(vault.batch, transfer);
    else if (sync.running) status = sync.text;
    else if (checking) status = vault.note;
  }
  if (browser) return { visible: true, canPause: true, ...browser };
  return {
    visible: !!member,
    active,
    paused: sessionPaused || savedPause,
    status,
    canPause: !!member && (checking || enrolled || sessionPaused || savedPause),
    setPaused: setVaultPaused,
    resume: resumeVaultSync,
    problem:
      member && !active && !plan.paused
        ? vault.problem || sync.problems[0] || ""
        : "",
  };
}

export const VaultActivity = memo(function VaultActivity({
  active,
  paused,
  status,
  problem,
}: ReturnType<typeof useVaultWork>) {
  const running = active && !paused && !problem;
  return (
    <button
      type="button"
      className="bare vaultActivity"
      data-id="vault-activity"
      data-running={running || undefined}
      data-paused={paused || undefined}
      data-problem={!!problem || undefined}
      aria-label="Open Selecta Vault"
      {...hint(
        "Selecta Vault",
        problem ? "Sync needs attention" : status || "Cloud storage",
      )}
      onClick={() => openVault()}
    >
      <Icon name="cloud" size={22} />
    </button>
  );
});
