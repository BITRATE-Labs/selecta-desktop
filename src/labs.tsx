import { useSyncExternalStore } from "react";
import { Icon } from "./icons";
import { buildKind } from "./flags";
import {
  labEnabled,
  labFeatures,
  labKey,
  type LabFeature,
} from "./lab-options";

const event = "selecta-labs-changed";
function subscribe(refresh: () => void) {
  window.addEventListener(event, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(event, refresh);
    window.removeEventListener("storage", refresh);
  };
}
export function useLab(feature: LabFeature) {
  return useSyncExternalStore(subscribe, () =>
    labEnabled(
      feature,
      "__TAURI_INTERNALS__" in window,
      undefined,
      buildKind() === "testing",
    ),
  );
}
export function setLab(feature: LabFeature, enabled: boolean) {
  localStorage.setItem(labKey(feature), String(enabled));
  window.dispatchEvent(new Event(event));
}
export function LabMark({ feature }: { feature: LabFeature }) {
  const { tier, name } = labFeatures[feature];
  const candidate = tier === "Candidate";
  return (
    <span
      role="img"
      aria-label={tier}
      data-hint={name + " · " + tier + " · Settings → Labs"}
      style={{
        display: "inline-flex",
        verticalAlign: "middle",
        color: candidate ? "var(--amber)" : "var(--accent)",
      }}
    >
      <Icon name={candidate ? "flaskCandidate" : "flask"} size={15} />
    </span>
  );
}
