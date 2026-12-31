import { cueWeights, type CueArt } from "./cue-art";
import { look, usualWeight, type Marker } from "./markers";
import "./marker-flag.css";

const sides = [undefined, "left", "right"] as const;
const words = { left: "Left", right: "Right" };
const weights = { thin: "Thin", bold: "Bold", top: "Boldest" };

/** Where a marker's flag goes and how much its line matters. */
export function MarkerFlag({
  marker,
  apply,
}: {
  marker: Marker;
  apply: (art: CueArt) => void;
}) {
  const art = look(marker);
  const usual = usualWeight(marker);
  return (
    <>
      <div className="markerFlag" role="group" aria-label="Flag">
        <span>Flag</span>
        {sides.map((side) => (
          <button
            key={side ?? "auto"}
            type="button"
            data-id={"flag-" + (side ?? "auto")}
            aria-pressed={art.side === side}
            onClick={() => apply({ ...art, side })}
          >
            {side ? words[side] : "Auto"}
          </button>
        ))}
      </div>
      <div className="markerFlag" role="group" aria-label="Line">
        <span>Line</span>
        {cueWeights.map((weight) => (
          <button
            key={weight}
            type="button"
            data-id={"line-" + weight}
            aria-pressed={(art.weight ?? usual) === weight}
            onClick={() =>
              apply({ ...art, weight: weight === usual ? undefined : weight })
            }
          >
            {weights[weight]}
          </button>
        ))}
      </div>
    </>
  );
}
