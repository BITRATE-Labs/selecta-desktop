import type { SavedLayout, Venue, VisualScene } from "./visual-show";
import simple from "./stage-simple.json";
import orbit from "./stage-orbit.json";
import "./destinations.css";

export const builtIn = { simple, orbit } as unknown as Record<
  Venue,
  VisualScene
>;
export const destinationName = {
  simple: "Full frame",
  orbit: "Orbit",
} satisfies Record<Venue, string>;

const destinations: { group?: string; venue: Venue }[] = [
  { venue: "simple" },
  { group: "BITRATE", venue: "orbit" },
];

/** Changing the output layout recalls its own draft and live picture. */
export function Destinations({
  value,
  disabled,
  pick,
  library,
}: {
  value: Venue;
  disabled?: boolean;
  pick: (venue: Venue) => void;
  library?: {
    saved: SavedLayout[];
    activeLayout?: string;
    recall: (layout: SavedLayout) => void;
  };
}) {
  const option = (venue: Venue) => (
    <option key={venue} value={venue}>
      {destinationName[venue]}
    </option>
  );
  return (
    <select
      className="destinations"
      aria-label="Output layout"
      data-agent="visuals.venue"
      value={library?.activeLayout ?? value}
      disabled={disabled}
      onChange={(e) => {
        const choice = e.currentTarget.value;
        if (choice === "simple" || choice === "orbit") return pick(choice);
        const saved = library?.saved.find((item) => item.id === choice);
        if (saved) library?.recall(saved);
      }}
    >
      {destinations.map(({ group, venue }) =>
        group ? (
          <optgroup key={group} label={group}>
            {option(venue)}
          </optgroup>
        ) : (
          option(venue)
        ),
      )}
      {library &&
        destinations.map(({ venue }) => {
          const items = library.saved.filter((item) => item.venue === venue);
          if (!items.length) return null;
          return (
            <optgroup key={venue} label={destinationName[venue] + " · Preview"}>
              {items.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </optgroup>
          );
        })}
    </select>
  );
}
