import { Reset } from "./reset-setting";
import { labFeatures, type LabFeature } from "./lab-options";
import { LabMark, setLab, useLab } from "./labs";
import { DeckPresentationSettings } from "./deck-presentation";
import { EnrichmentSettings } from "./enrichment";

function LabOption({ feature }: { feature: LabFeature }) {
  const spec = labFeatures[feature];
  const enabled = useLab(feature);
  const unavailable = spec.desktop && !("__TAURI_INTERNALS__" in window);
  return (
    <div className="labOption">
      <label className="labRow">
        <span>
          <LabMark feature={feature} /> {spec.name}
        </span>
        {unavailable ? (
          <small>Desktop only</small>
        ) : (
          <input
            type="checkbox"
            data-id={"lab-" + feature}
            checked={enabled}
            onChange={(e) => setLab(feature, e.currentTarget.checked)}
          />
        )}
      </label>
      {!unavailable && <Reset name={"labs." + feature} />}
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
