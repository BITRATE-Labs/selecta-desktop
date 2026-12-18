import type { JumpCheck, Tap } from "./api";

function state(t: Tap) {
  if (t.interrupted) return "Interrupted";
  if (t.unmatched) return "Extra release";
  if (t.suppressed) return "Repeat ignored";
  if (t.held) return "Held";
  if (!t.presses) return "Tap";
  if (t.presses !== t.releases) return "No release";
  if (t.presses > 1) return t.presses + " taps";
  return "OK";
}

export function JumpTest({
  card,
  reset,
}: {
  card: JumpCheck | null;
  reset: () => void;
}) {
  const labels = card?.taps.map(state);
  const matched = labels?.filter((s) => s === "OK").length ?? 0;
  return (
    <div className="tapCheck">
      <div className="lastControl">
        <strong data-id="tap-bank">
          {card
            ? "Deck " +
              card.deck +
              " · Page " +
              card.page +
              (card.shift ? " · Shift" : "")
            : "Waiting for Beat Jump"}
        </strong>
        <span data-id="tap-result" role="status">
          {matched === 8 ? "All eight released" : matched + " of 8"}
        </span>
      </div>
      <div className="tapGrid">
        {Array.from({ length: 8 }, (_, i) => {
          const label = labels?.[i] ?? "Tap",
            offset = card?.beats[i];
          const t = card?.taps[i];
          return (
            <div
              key={i}
              data-id={"tap-" + i}
              className={
                label === "OK"
                  ? "received"
                  : label === "Tap"
                    ? ""
                    : "inspectTap"
              }
              title={
                t
                  ? [
                      t.presses + " pressed",
                      t.releases + " released",
                      t.suppressed + " repeats ignored",
                      t.unmatched + " extra releases",
                      t.interrupted + " interrupted",
                    ].join(" · ")
                  : undefined
              }
            >
              <b>
                {offset == null
                  ? "Pad " + (i + 1)
                  : (offset > 0 ? "+" : "−") + Math.abs(offset)}
              </b>
              <span>{label}</span>
            </div>
          );
        })}
      </div>
      <div className="checkPattern">
        <small>Each deck, page and Shift state has its own count.</small>
        <button
          data-id="tap-reset"
          onClick={reset}
          disabled={!card}
          title="Clear the tap counts for all decks. The message log stays intact."
        >
          Reset taps
        </button>
      </div>
    </div>
  );
}
