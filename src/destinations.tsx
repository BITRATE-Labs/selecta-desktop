import type { Venue, VisualScene } from "./visual-show";
import { LayoutPicture } from "./visual-tiles";
import simple from "./stage-simple.json";
import orbit from "./stage-orbit.json";
import heart from "./bitrate.png";
import "./destinations.css";

export const builtIn = { simple, orbit } as unknown as Record<
  Venue,
  VisualScene
>;
export const destinationName = {
  simple: "Full frame",
  orbit: "Orbit",
} satisfies Record<Venue, string>;

/** Where the visuals go: any screen, or a world with its own layout. */
export function Destinations({
  value,
  disabled,
  pick,
}: {
  value: Venue;
  disabled?: boolean;
  pick: (venue: Venue) => void;
}) {
  const button = (venue: Venue) => (
    <button
      type="button"
      data-agent={"visuals.venue-" + venue}
      disabled={disabled}
      aria-pressed={value === venue}
      onClick={() => {
        if (value !== venue) pick(venue);
      }}
    >
      <LayoutPicture layout={builtIn[venue]} base="" />
      {destinationName[venue]}
    </button>
  );
  return (
    <div className="destinations" role="group" aria-label="Destination">
      {button("simple")}
      <span role="group" aria-label="BITRATE">
        <img src={heart} alt="" /> BITRATE {button("orbit")}
      </span>
    </div>
  );
}
