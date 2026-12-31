import type { Venue, VisualScene } from "./visual-show";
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
}: {
  value: Venue;
  disabled?: boolean;
  pick: (venue: Venue) => void;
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
      value={value}
      disabled={disabled}
      onChange={(e) => pick(e.currentTarget.value as Venue)}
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
    </select>
  );
}
