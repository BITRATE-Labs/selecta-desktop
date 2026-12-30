import { deckLimits, type RoomAllocation } from "./room-deck-policy";
import { useSetting, setSetting } from "./settings-store";
import "./room-deck-options.css";

function DeckChoices({
  label,
  prefix,
  value,
  accept,
  room = false,
  max = 4,
}: {
  label: string;
  prefix: string;
  value: string;
  accept: (choice: string) => void;
  room?: boolean;
  max?: number;
}) {
  return (
    <div className="roomDeckChoice">
      <span>{label}</span>
      <div role="group" aria-label={label} className="joined">
        {(room ? ["room", "2", "4"] : ["2", "4"]).map((option) => (
          <button
            key={option}
            type="button"
            data-id={prefix + "-" + option}
            disabled={Number(option) > max}
            aria-pressed={value === option}
            onClick={() => accept(option)}
          >
            {option === "room" ? "Room default" : option}
          </button>
        ))}
      </div>
    </div>
  );
}

export function JoinDecks() {
  return (
    <DeckChoices
      label="Decks when joining"
      room
      prefix="join-decks"
      value={useSetting("room.joinDecks")}
      accept={(choice) => setSetting("room.joinDecks", choice)}
    />
  );
}

export function DeckAllocation({
  value,
  change,
  prefix,
}: {
  value: RoomAllocation;
  change: (next: Required<RoomAllocation>) => void;
  prefix: "start" | "startup" | "room";
}) {
  const limits = deckLimits(value);
  return (
    <div className="roomAllocation">
      <DeckChoices
        label="Maximum per DJ"
        prefix={prefix + "-max"}
        value={String(limits.max)}
        accept={(max) =>
          change({
            maxDecks: Number(max),
            defaultDecks: Math.min(limits.default, Number(max)),
          })
        }
      />
      <DeckChoices
        label="Room default"
        prefix={prefix + "-default"}
        value={String(limits.default)}
        max={limits.max}
        accept={(count) =>
          change({ maxDecks: limits.max, defaultDecks: Number(count) })
        }
      />
    </div>
  );
}
