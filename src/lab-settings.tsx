import { Row } from "./settings-rows";
import { labFeatures, type LabFeature } from "./lab-options";
import { LabMark, setLab, useLab } from "./labs";
import { DeckPresentationSettings } from "./deck-presentation";

function LabOption({ feature }: { feature: LabFeature }) {
  const spec = labFeatures[feature];
  const enabled = useLab(feature);
  const unavailable = spec.desktop && !("__TAURI_INTERNALS__" in window);
  return (
    <Row id={"labs." + feature}>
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
        {enabled && feature === "deckPresentation" && (
          <DeckPresentationSettings />
        )}
      </div>
    </Row>
  );
}

export function LabSettings() {
  return (
    <>
      {(["Experimental", "Candidate"] as const).map((tier) => {
        const features = (Object.keys(labFeatures) as LabFeature[]).filter(
          (k) => labFeatures[k].tier === tier,
        );
        return (
          features.length > 0 && (
            <section className="labGroup" key={tier}>
              <h3>{tier === "Candidate" ? "Candidates" : "Experiments"}</h3>
              {features.map((feature) => (
                <LabOption key={feature} feature={feature} />
              ))}
            </section>
          )
        );
      })}
    </>
  );
}
