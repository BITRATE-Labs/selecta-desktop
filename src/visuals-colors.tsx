import { defaultSplit, type DeckSplit } from "./shader/cells";
import { paces } from "./shader/director";

const modes = {
  off: "Off",
  fixed: "Fixed",
  rotate: "Rotate",
  drift: "Drift",
} as const;
const edges = { 0: "None", 35: "Soft", 100: "Bright" };

/** Affects shader scenes everywhere, including manually assigned scenes. */
export function DeckColors({
  value = defaultSplit,
  onChange,
}: {
  value?: DeckSplit;
  onChange: (division: DeckSplit) => void;
}) {
  return (
    <div
      className="vjRow"
      role="group"
      aria-label="Deck colors"
      data-hint="Give each audible deck a share of the picture based on its level. Affects visuals across all screens."
    >
      <strong>Deck colors</strong>
      <select
        aria-label="Deck color split"
        data-agent="visuals.split-mode"
        value={value.mode}
        onChange={(e) =>
          onChange({ ...value, mode: e.target.value as DeckSplit["mode"] })
        }
      >
        {Object.entries(modes).map(([mode, label]) => (
          <option key={mode} value={mode}>
            {label}
          </option>
        ))}
      </select>
      {(value.mode === "rotate" || value.mode === "drift") && (
        <select
          aria-label="Length of one cycle"
          data-agent="visuals.split-bars"
          value={value.bars}
          onChange={(e) => onChange({ ...value, bars: Number(e.target.value) })}
        >
          {paces
            .filter((n) => n > 0)
            .map((n) => (
              <option key={n} value={n}>
                {n} bars
              </option>
            ))}
        </select>
      )}
      {value.mode !== "off" && (
        <>
          <label>
            Tint
            <select
              data-agent="visuals.split-tint"
              value={value.tint}
              onChange={(e) =>
                onChange({ ...value, tint: Number(e.target.value) })
              }
            >
              {[25, 50, 75, 100].map((n) => (
                <option key={n} value={n}>
                  {n}%
                </option>
              ))}
            </select>
          </label>
          <label>
            Edge
            <select
              data-agent="visuals.split-edge"
              value={value.edge}
              onChange={(e) =>
                onChange({ ...value, edge: Number(e.target.value) })
              }
            >
              {Object.entries(edges).map(([edge, label]) => (
                <option key={edge} value={edge}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
    </div>
  );
}
