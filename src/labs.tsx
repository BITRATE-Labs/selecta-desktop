import { Icon } from "./icons";
import { labAvailable, labFeatures, type LabFeature } from "./lab-options";
import { setSetting, useSetting } from "./settings-store";

export function useLab(feature: LabFeature) {
  const value = useSetting(`labs.${feature}` as const);
  return labAvailable(feature, "__TAURI_INTERNALS__" in window) && value;
}
export function setLab(feature: LabFeature, enabled: boolean) {
  setSetting(`labs.${feature}`, enabled);
}
export function LabMark({ feature }: { feature: LabFeature }) {
  const { tier } = labFeatures[feature];
  const candidate = tier === "Candidate";
  return (
    <span
      role="img"
      aria-label={tier}
      data-hint={tier}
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
