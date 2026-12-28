import { localStorage } from "./window-storage.ts";
import { useEffect, useState, type ComponentType } from "react";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { openVault } from "./selecta-account";
import { SyncScope } from "./vault-options";
import "./feature-steps.css";

type StepProps = { complete: (after?: () => void) => void };
type Feature = {
  id: string;
  title: string;
  duringSetup: boolean;
  Step: ComponentType<StepProps>;
};
// A new prompt gets a permanent ID. Skipping releases still offers each
// unanswered step, and changing the release number never repeats an answer.
const features: readonly Feature[] = [
  {
    id: "vault-sync-v1",
    title: "Sync your library to Vault",
    duringSetup: true,
    Step: VaultStep,
  },
];
const key = (feature: Feature) => "selecta.feature." + feature.id;
function awaiting(setup: boolean) {
  try {
    return features.filter(
      (f) => (!setup || f.duringSetup) && !localStorage.getItem(key(f)),
    );
  } catch {
    return [];
  }
}
function acknowledge(f: Feature) {
  try {
    localStorage.setItem(key(f), "done");
  } catch {
    /* Optional prompts never block the decks. */
  }
}
export function hasFeatureSteps(setup = false) {
  return !!awaiting(setup).length;
}
export function pendingFeatureTitle() {
  return awaiting(false)[0]?.title;
}
export function skipSetupSteps() {
  awaiting(true).forEach(acknowledge);
}

function VaultStep({ complete }: StepProps) {
  return (
    <div className="featureVault" data-id="feature-vault">
      <div className="featureIntro">
        <Icon name="cloud" size={25} />
        <div>
          <strong>Keep a copy on Selecta</strong>
          <SyncScope />
        </div>
      </div>
      <div className="featureChoices">
        <button
          type="button"
          data-id="feature-choose"
          onClick={() => complete()}
        >
          <Icon name="playlist" size={20} />
          <strong>Choose tracks myself</strong>
          <small>
            Sync any tracks or playlists from your library when you want.
          </small>
        </button>
        <button
          type="button"
          data-id="feature-whole"
          onClick={() => complete(() => openVault({ whole: true }))}
        >
          <Icon name="cloud" size={20} />
          <strong>Sync my whole library</strong>
          <small>
            Review your Selecta account and confirm before anything uploads.
          </small>
        </button>
      </div>
    </div>
  );
}

export function FeatureSteps({
  setup = false,
  notes,
  close,
}: {
  setup?: boolean;
  notes?: () => void;
  close: () => void;
}) {
  const [steps] = useState(() => awaiting(setup));
  const [index, move] = useState(0);
  const feature = steps[index];
  useEffect(() => {
    if (!feature) close();
  }, [feature, close]);
  if (!feature) return null;
  const { Step } = feature;
  function complete(after?: () => void) {
    acknowledge(feature);
    if (!after && index + 1 < steps.length) move(index + 1);
    else {
      close();
      after?.();
    }
  }
  return (
    <Pop title={feature.title} close={close}>
      <div className="featureSteps">
        <Step key={feature.id} complete={complete} />
        <div className="featureFooter">
          {notes && steps.length === 1 ? (
            <button type="button" className="bare" onClick={notes}>
              Read release notes
            </button>
          ) : (
            <small>
              {setup ? "Setup" : "New in Selecta"}
              {steps.length > 1 && ` · ${index + 1} of ${steps.length}`}
            </small>
          )}
          <button
            type="button"
            className="bare"
            data-id="feature-later"
            onClick={close}
          >
            Ask me next time
          </button>
        </div>
      </div>
    </Pop>
  );
}
