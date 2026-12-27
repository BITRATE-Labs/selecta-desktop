import { useState } from "react";
import { complain, send } from "./api";
import labels from "./settings-labels.json";
import { rules } from "./settings-registry";
import { useNativeSetting } from "./settings-store";

type Range = { min: number | null; max: number | null };

export function AnalysisBpm() {
  const saved = useNativeSetting("analysis_bpm") as Range | undefined;
  if (!saved) return null;
  return <Limits key={JSON.stringify(saved)} saved={saved} />;
}

function hasDraft(form: HTMLFormElement) {
  return Array.from(form.querySelectorAll("input")).some(
    (input) => input.validity.badInput || input.value !== input.defaultValue,
  );
}

function Limits({ saved }: { saved: Range }) {
  const [error, warn] = useState(false);
  async function apply(form: HTMLFormElement) {
    const read = (name: string) => {
      const input = form.elements.namedItem(name) as HTMLInputElement;
      return input.value === "" ? null : input.valueAsNumber;
    };
    const min = read("min"),
      max = read("max");
    if (!form.checkValidity() || (min !== null && max !== null && min > max)) {
      warn(true);
      return;
    }
    warn(false);
    if (min === saved.min && max === saved.max) return;
    try {
      await send("deck_setting", {
        setting: "analysis_bpm",
        value: { min, max },
      });
    } catch (e) {
      form.reset();
      complain(e);
    }
  }
  return (
    <form
      className="settingLine bpmLimits"
      onBlur={(e) => {
        // Tab between the two inputs freely, then validate and save the pair.
        if (!e.currentTarget.contains(e.relatedTarget))
          void apply(e.currentTarget);
      }}
      onSubmit={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // Arriving from search focuses the first limit. Leave Escape to
          // Settings unless there is an unfinished edit to discard.
          if (!error && !hasDraft(e.currentTarget)) return;
          e.stopPropagation();
          e.currentTarget.reset();
          warn(false);
        }
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
      }}
    >
      <span>
        {rules.analysis_bpm.label}
        <small id="analysis-hint">{labels.analysisHint}</small>
        {error && <small role="alert">{labels.analysisInvalid}</small>}
      </span>
      {(["min", "max"] as const).map((k) => (
        <label key={k}>
          {k === "min" ? labels.analysisMin : labels.analysisMax}
          <input
            type="number"
            data-id={"analysis-" + k}
            name={k}
            min={30}
            max={360}
            step={1}
            aria-describedby="analysis-hint"
            aria-invalid={error}
            defaultValue={saved[k] ?? ""}
            placeholder={labels.analysisOpen}
          />
        </label>
      ))}
    </form>
  );
}
