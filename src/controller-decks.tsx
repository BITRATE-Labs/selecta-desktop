import { useState } from "react";
import type { DeckLayout, DeckRouting, MidiModel } from "./api";
import { midiDecks, midiModelLabel } from "./midi-models";

type Hand = keyof DeckLayout;
export type OrderChange =
  | { action: "room"; slots: number[] | null }
  | { action: "assign"; layout: DeckLayout }
  | { action: "reset" }
  | { action: "next"; side: number }
  | { action: "select"; side: number; deck: number }
  | { action: "follow"; side: number; deck: number; from: number };

const hands = ["left", "right"] as const;
const name = { left: "Left", right: "Right" };

function Channels({
  draft,
  edit,
}: {
  draft: DeckLayout;
  edit: (next: DeckLayout) => void;
}) {
  return (
    <div className="physicalChannels">
      {[0, 1, 2, 3].map((p) => {
        const hand = hands[p % 2],
          order = draft[hand],
          pos = p >> 1;
        function set(deck: number) {
          if (!deck) return edit({ ...draft, [hand]: order.slice(0, 1) });
          const next = order.slice();
          const old = next.indexOf(deck);
          if (old !== -1 && next[pos] !== undefined) next[old] = next[pos];
          else if (old !== -1) return;
          next[Math.min(pos, next.length)] = deck;
          edit({ ...draft, [hand]: next });
        }
        return (
          <label key={p}>
            Channel {p + 1}
            <select
              data-id={"channel-" + (p + 1)}
              aria-label={"Physical channel " + (p + 1)}
              value={order[pos] ?? 0}
              onChange={(e) => set(+e.currentTarget.value)}
            >
              {pos === 1 ? (
                <option value={0}>Same as {p - 1}</option>
              ) : (
                !order.length && <option value={0}>Choose</option>
              )}
              {Array.from({ length: 8 }, (_, i) => (
                <option key={i} value={i + 1}>
                  Deck {i + 1}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

function Order({
  hand,
  decks,
  update,
}: {
  hand: Hand;
  decks: number[];
  update: (value: number[]) => void;
}) {
  return (
    <div className="deckOrder">
      <strong>{name[hand]}</strong>
      <div className="deckOrderList" aria-label={name[hand] + " deck order"}>
        {decks.length ? decks.join(" → ") : "Choose a deck"}
      </div>
      <div
        className="deckChoices"
        role="group"
        aria-label={name[hand] + " assignments"}
      >
        {Array.from({ length: 8 }, (_, i) => {
          const n = i + 1;
          const on = decks.includes(n);
          return (
            <button
              key={n}
              aria-label={name[hand] + " deck " + n}
              aria-pressed={on}
              data-id={"route-" + hand + "-" + n}
              onClick={() =>
                update(on ? decks.filter((d) => d !== n) : [...decks, n])
              }
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ControllerDecks({
  routing,
  model,
  change,
  learn,
  disabled,
}: {
  routing: DeckRouting;
  model?: MidiModel | null;
  change: (edit: OrderChange) => Promise<void>;
  learn?: (target: string) => void;
  disabled?: boolean;
}) {
  const [draft, edit] = useState<DeckLayout>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const { layout, slots, active } = routing;
  const four = midiDecks(model) === 4;
  async function run(request: OrderChange) {
    if (busy) return;
    wait(true);
    warn("");
    try {
      await change(request);
      edit(undefined);
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset
      className="controllerDecks"
      disabled={disabled || busy}
      data-id="controller-decks"
    >
      <div className="deckAssignmentHeading">
        <strong>Deck Select</strong>
        <small>
          {model ? midiModelLabel(model) : "MIDI Learn"}
          {routing.room ? " · Room assignment" : ""}
        </small>
        {!draft && (
          <button
            data-id="edit-deck-order"
            onClick={() => {
              warn("");
              edit(layout);
            }}
          >
            Edit assignments
          </button>
        )}
      </div>
      {draft ? (
        <>
          {four && <Channels draft={draft} edit={edit} />}
          <p>
            {four
              ? "Each side switches between its two channels. Add more decks below to cycle through a longer order."
              : "Pick decks in order. Tap again to remove. Each side starts on its first deck."}
          </p>
          <div className="controllerSides">
            {hands.map((hand) => (
              <Order
                key={hand}
                hand={hand}
                decks={draft[hand]}
                update={(decks) => edit({ ...draft, [hand]: decks })}
              />
            ))}
          </div>
          <div className="deckOrderActions">
            <button
              data-id="swap-deck-order"
              onClick={() => edit({ left: draft.right, right: draft.left })}
            >
              Swap sides
            </button>
            <button
              className="bare"
              data-id="reset-deck-order"
              onClick={() => void run({ action: "reset" })}
            >
              Restore defaults
            </button>
            <button
              className="bare cancel"
              onClick={() => {
                edit(undefined);
                warn("");
              }}
            >
              Cancel
            </button>
            <button
              className="primary"
              data-id="apply-deck-order"
              disabled={!draft.left.length || !draft.right.length}
              onClick={() => void run({ action: "assign", layout: draft })}
            >
              Apply
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="controllerSides">
            {hands.map((hand, side) => {
              const selected = slots[active[side]] + 1;
              const decks = layout[hand];
              return (
                <div className="controllerHand" key={hand}>
                  <div>
                    <strong>{name[hand]}</strong>
                    <span
                      className="currentChannel"
                      data-id={"current-" + hand}
                    >
                      Deck {selected}
                    </span>
                    {decks.length > 1 && (
                      <button
                        aria-label={"Next deck on " + hand}
                        data-id={"next-" + hand}
                        onClick={() => void run({ action: "next", side })}
                      >
                        Next <kbd>{side ? "." : ","}</kbd>
                      </button>
                    )}
                  </div>
                  {decks.length > 1 && (
                    <div
                      className="deckChoices"
                      role="group"
                      aria-label={name[hand] + " Deck Select"}
                    >
                      {decks.map((deck) => (
                        <button
                          key={deck}
                          aria-pressed={selected === deck}
                          aria-label={"Control deck " + deck + " on " + hand}
                          data-id={"select-" + hand + "-" + deck}
                          onClick={() =>
                            void run({ action: "select", side, deck })
                          }
                        >
                          {deck}
                        </button>
                      ))}
                    </div>
                  )}
                  {learn && decks.length > 1 && (
                    <button
                      className="bare mapNext"
                      data-id={"learn-next-" + hand}
                      onClick={() => learn("mix.next" + hand)}
                    >
                      Learn next {hand} deck
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {four && (
            <div
              className="channelSummary"
              aria-label="Physical channel assignments"
            >
              {slots.map((target, p) => (
                <span key={p} data-id={"channel-map-" + (p + 1)}>
                  CH {p + 1} → <strong>{target + 1}</strong>
                </span>
              ))}
            </div>
          )}
          {!model && (
            <p>
              These assignments apply to learned left and right controls.
              Connect a controller to set its deck order.
            </p>
          )}
        </>
      )}
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
