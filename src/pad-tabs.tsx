import { useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import type { PadBank } from "./music";
import { extraBanks, moreBanks, moveBank, padNames } from "./pad-banks";
import {
  defaultFor,
  setSetting,
  settingsSaved,
  useSetting,
} from "./settings-store";
import { Pop } from "./pop";
import "./pad-tabs.css";

const key = "decks.padTabs";

export function usePadTabs() {
  return useSetting(key) as PadBank[];
}

export function PadTabsEditor({ close }: { close: () => void }) {
  const tabs = usePadTabs();
  const [draft, change] = useState(tabs);
  const [saving, busy] = useState(false);
  const [error, fail] = useState(false);
  const more = moreBanks(draft);
  const extra = extraBanks(draft);

  async function save() {
    busy(true);
    fail(false);
    try {
      setSetting(key, draft);
      await settingsSaved();
      close();
    } catch {
      fail(true);
      busy(false);
    }
  }

  return createPortal(
    <Pop title="Pad tabs" close={close}>
      <div className="padTabEditor">
        <p>Choose tabs for every deck. Other modes appear when selected.</p>
        <div className="bankLists">
          <section>
            <h3>On deck</h3>
            {!draft.length && <p>Only the active mode</p>}
            {draft.map((mode, i) => (
              <div className="pinnedMode" key={mode}>
                <span>{padNames[mode]}</span>
                {([-1, 1] as const).map((direction) => (
                  <button
                    key={direction}
                    aria-label={
                      "Move " +
                      padNames[mode] +
                      (direction < 0 ? " up" : " down")
                    }
                    disabled={
                      saving ||
                      i + direction < 0 ||
                      i + direction >= draft.length
                    }
                    onClick={() => change(moveBank(draft, i, i + direction))}
                  >
                    <Icon name="down" size={14} />
                  </button>
                ))}
                <button
                  disabled={saving}
                  aria-label={"Move " + padNames[mode] + " to menu"}
                  data-hint="Move to menu"
                  onClick={() => change(draft.filter((k) => k !== mode))}
                >
                  <Icon name="minus" size={14} />
                </button>
              </div>
            ))}
          </section>
          <section>
            <h3>In menu</h3>
            {!more.length && <p>All modes are on deck</p>}
            {more.map((mode) => (
              <button
                key={mode}
                className="pinMode"
                disabled={saving}
                aria-label={"Add " + padNames[mode] + " to tabs"}
                onClick={() => change([...draft, mode])}
              >
                <Icon name="plus" size={14} />
                {padNames[mode]}
              </button>
            ))}
          </section>
        </div>
        <section className="widePadOrder">
          <h3>Extra pads on wide decks</h3>
          <p>
            Turn them on or off in Layout → Decks. The active mode stays by
            Play. Up to three others appear in this order.
          </p>
          <p role="status">
            {extra.length
              ? extra.map((mode) => padNames[mode]).join(" → ")
              : "Add Beat jump, Hot cue, Loop or Key shift to show extra pads."}
          </p>
        </section>
        {error && <p role="alert">Couldn’t save pad tabs. Try again.</p>}
        <div className="savePadTabs">
          <button
            className="bare"
            disabled={saving}
            onClick={() => change(defaultFor(key) as PadBank[])}
          >
            Use defaults
          </button>
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={save} disabled={saving}>
            Save
          </button>
        </div>
      </div>
    </Pop>,
    document.body,
  );
}
