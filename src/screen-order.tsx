import { numberedSlots, swapSlots, validSlots } from "./deck-order";
import type { Layout, Pane, Preset, Update, View } from "./layout";
import { layoutKey } from "./settings-values";
import { Reset } from "./reset-setting";

export function ScreenOrder({
  layout,
  patch,
  tab,
  preset,
  view,
}: {
  layout: Layout;
  patch: Update;
  tab: Pane;
  preset: Preset;
  view: View;
}) {
  const decks = tab === "Decks";
  if (!decks && tab !== "Mixer" && tab !== "Waves") return null;
  const name = decks ? "Deck" : tab === "Waves" ? "Waveform" : "Channel";
  const key = decks
    ? "deckSlots"
    : tab === "Waves"
      ? "waveSlots"
      : "channelSlots";
  const value = layout[key];
  const mode = decks ? layout.deckOrder : validSlots(value) ? "custom" : "auto";
  const slots = validSlots(value) ? value : numberedSlots;
  return (
    <>
      <div className="prefChoice">
        <label>
          {name} order
          <select
            value={mode}
            data-id={key + "-mode"}
            onChange={(e) => {
              const order = e.target.value;
              patch(
                decks
                  ? { deckOrder: order }
                  : { [key]: order === "auto" ? "auto" : slots },
              );
            }}
          >
            {decks ? (
              <>
                <option value="numbered">Deck number</option>
                <option value="controller">Follow controller</option>
              </>
            ) : (
              <option value="auto">
                {tab === "Waves" ? "Follow decks" : "Use mixer layout"}
              </option>
            )}
            <option value="custom">Custom</option>
          </select>
        </label>
        <Reset name={layoutKey(decks ? "deckOrder" : key, preset, view)} />
      </div>
      {mode === "custom" && (
        <div className="screenOrder">
          <div>
            <span>
              {decks
                ? "Across each row"
                : tab === "Waves"
                  ? "Top to bottom"
                  : "Left to right"}
            </span>
            <button
              className="bare"
              type="button"
              disabled={slots === numberedSlots}
              onClick={() => patch({ [key]: numberedSlots })}
            >
              1–8
            </button>
          </div>
          <div className="screenSlots">
            {Array.from(slots, (deck, index) => (
              <select
                key={index}
                aria-label={name + " position " + (index + 1)}
                data-id={key + "-" + (index + 1)}
                value={deck}
                style={{ color: "var(--" + "abcdefgh"[Number(deck) - 1] + ")" }}
                onChange={(e) =>
                  patch({ [key]: swapSlots(slots, index, e.target.value) })
                }
              >
                {Array.from(numberedSlots, (n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            ))}
          </div>
          <small>
            Choose a deck to swap positions. Hidden decks keep their places.
          </small>
        </div>
      )}
    </>
  );
}

const docks = [
  {
    k: "waveDock",
    label: "Waveform position",
    pane: "Waves",
    options: [
      ["above", "Above decks"],
      ["below", "Below decks"],
    ],
  },
  {
    k: "mixerDock",
    label: "Mixer position",
    pane: "Mixer",
    options: [
      ["left", "Left edge"],
      ["center", "Between decks"],
      ["right", "Right edge"],
    ],
  },
  {
    k: "libraryDock",
    label: "Library position",
    pane: "Library",
    options: [
      ["below", "Below decks"],
      ["above", "Above decks"],
      ["left", "Left side"],
      ["right", "Right side"],
    ],
  },
  {
    k: "footerDock",
    label: "Status bar",
    pane: "Decks",
    options: [
      ["bottom", "Bottom"],
      ["top", "Below header"],
    ],
  },
] as const;
export function DockControls({
  layout,
  patch,
  tab,
  preset,
  view,
}: {
  layout: Layout;
  patch: Update;
  tab: Pane;
  preset: Preset;
  view: View;
}) {
  const side = layout.libraryDock === "left" || layout.libraryDock === "right";
  return (
    <>
      {docks
        .filter((item) => item.pane === tab)
        .map(({ k, label, options }) => (
          <div key={k} className="prefChoice">
            <label>
              {label}
              <select
                data-id={"pref-" + k}
                value={layout[k]}
                onChange={(e) => patch({ [k]: e.target.value })}
              >
                {options.map(([v, text]) => (
                  <option value={v} key={v}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <Reset name={layoutKey(k, preset, view)} />
          </div>
        ))}
      {tab === "Library" && side && (
        <>
          <div className="prefChoice">
            <label>
              Library width · {layout.libraryWidth}%
              <input
                type="range"
                data-id="pref-libraryWidth"
                disabled={layout.locked}
                min={20}
                max={48}
                value={layout.libraryWidth}
                onChange={(e) => patch({ libraryWidth: +e.target.value })}
              />
            </label>
            <Reset
              name={layoutKey("libraryWidth", preset, view)}
              disabled={layout.locked}
            />
          </div>
          <small className="dockNote">
            On narrow windows, the library moves below the decks.
          </small>
        </>
      )}
    </>
  );
}
