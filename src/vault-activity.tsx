import { memo } from "react";
import { hint } from "./deck-hints";
import { Icon } from "./icons";
import { openVault } from "./selecta-account";
import { useSync } from "./selecta-sync";
import { setVaultPaused, useVault } from "./vault-state";
import { pending } from "./vault-work";
import "./vault-activity.css";

export function useVaultWork() {
  const vault = useVault();
  const { member, plan, sessionPaused } = vault;
  const sync = useSync();
  const checking = sync.running || (vault.working && !plan.paused);
  const enrolled = vault.planReady && !plan.paused && pending(plan);
  const active = !!member && (checking || !!vault.fetching || sessionPaused);
  let status = "";
  if (member) {
    if (sessionPaused) status = "Sync paused";
    else if (vault.fetching) status = "Downloading from Vault…";
    else if (sync.running) status = sync.text;
    else if (checking) status = vault.note;
    else if (plan.paused) status = "Paused in Vault";
  }
  return {
    active,
    paused: sessionPaused,
    status,
    canPause: !!member && (checking || enrolled || sessionPaused),
    setPaused: setVaultPaused,
    problem:
      member && !active && !plan.paused
        ? vault.problem || sync.problems[0] || ""
        : "",
  };
}

// The desk updates on every playback snapshot. Only sync events need to
// change this button, and the empty slot keeps its neighbours in place.
export const VaultActivity = memo(function VaultActivity({
  open,
}: {
  open?: () => void;
}) {
  const { active, paused, status, problem } = useVaultWork();
  const failed = !!problem;
  return (
    <span className="vaultSlot">
      {(active || failed) && (
        <button
          type="button"
          className="bare vaultActivity"
          data-id="vault-activity"
          data-problem={failed || undefined}
          data-paused={paused || undefined}
          aria-haspopup="dialog"
          aria-label={open ? "Open background work" : "Open Vault sync"}
          {...hint(
            failed ? "Vault sync needs attention" : "Vault sync",
            status || "Open Vault for details",
          )}
          onClick={open ?? (() => openVault())}
        >
          {failed ? (
            <Icon name="warning" size={17} />
          ) : (
            <>
              <svg
                width="22"
                height="22"
                viewBox="0 0 22 22"
                aria-hidden="true"
              >
                <path
                  d="M6.2 19a5.2 5.2 0 0 1-1.4-10.2A6.4 6.4 0 0 1 17.4 8a5.6 5.6 0 0 1-1 11Z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.35"
                />
                {paused && (
                  <g>
                    <circle cx="17.5" cy="17.5" r="4.5" fill="currentColor" />
                    <path
                      d="M16 15v5m3-5v5"
                      stroke="var(--panel)"
                      strokeWidth="1.6"
                    />
                  </g>
                )}
              </svg>
              <span className="vaultRibbon" aria-hidden="true" />
            </>
          )}
        </button>
      )}
    </span>
  );
});
