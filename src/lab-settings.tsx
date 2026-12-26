import { useState } from "react";
import { labFeatures, type LabFeature } from "./lab-options";
import { LabMark, setLab, useLab } from "./labs";
import { DeckPresentationSettings } from "./deck-presentation";
import { EnrichmentSettings } from "./enrichment";

function LabOption({ feature }: { feature: LabFeature }) {
  const spec = labFeatures[feature];
  const enabled = useLab(feature);
  const [error, warn] = useState(false);
  const unavailable = spec.desktop && !("__TAURI_INTERNALS__" in window);
  return (
    <div className="labOption">
      <label className="labRow">
        <span>
          <LabMark feature={feature} /> {spec.name}
        </span>
        <span className="labNote" id={"lab-note-" + feature}>
          {spec.description}
        </span>
        {unavailable ? (
          <small>Desktop only</small>
        ) : (
          <input
            type="checkbox"
            data-id={"lab-" + feature}
            checked={enabled}
            aria-describedby={"lab-note-" + feature}
            onChange={(e) => {
              try {
                setLab(feature, e.currentTarget.checked);
                warn(false);
              } catch {
                warn(true);
              }
            }}
          />
        )}
      </label>
      {error && <p role="alert">Couldn’t save this setting on this device.</p>}
      {enabled && feature === "deckPresentation" && (
        <DeckPresentationSettings />
      )}
      {enabled && feature === "enrichment" && <EnrichmentSettings />}
    </div>
  );
}

export function LabSettings() {
  return (
    <>
      {(["Experimental", "Candidate"] as const).map((tier) => (
        <section className="labGroup" key={tier}>
          <h3>{tier === "Candidate" ? "Candidates" : "Experiments"}</h3>
          <p>
            {tier === "Candidate"
              ? "We’re deciding whether to keep these features."
              : "Changes apply immediately on this device."}
          </p>
          {(Object.keys(labFeatures) as LabFeature[])
            .filter((k) => labFeatures[k].tier === tier)
            .map((feature) => (
              <LabOption key={feature} feature={feature} />
            ))}
        </section>
      ))}
    </>
  );
}
