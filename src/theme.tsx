import {
  chooseTheme,
  useRoomPalette,
  useDeskScheme,
  useTone,
} from "./theme-session";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { defaultColors, palette, parts, type Palettes } from "./desk-palette";
import { ChooseColor } from "./choose-color";
import { useSetting, setSetting } from "./settings-store";
import { Line, Row } from "./settings-rows";
import { LogoChoice } from "./title-logo";
import { Pop } from "./widgets";
import "./theme.css";

export function DeskTheme() {
  const { tone, chosen } = useDeskScheme();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = tone;
    if (tone === "dark" && !chosen) return;
    const variables = Object.entries(
      palette({ ...defaultColors[tone], ...chosen }),
    );
    root.dataset.palette = "active";
    for (const [key, value] of variables)
      root.style.setProperty("--desk-" + key, value);
    return () => {
      delete root.dataset.palette;
      for (const [key] of variables) root.style.removeProperty("--desk-" + key);
    };
  }, [tone, chosen]);
  return null;
}

export function ThemeChoice() {
  const mode = useSetting("display.theme");
  return (
    <label className="themeChoice">
      Theme
      <select
        aria-label="Theme"
        value={mode}
        onChange={(e) => {
          chooseTheme();
          setSetting("display.theme", e.currentTarget.value);
        }}
      >
        <option value="dark">Dark</option>
        <option value="light">Light</option>
        <option value="system">Use system theme</option>
      </select>
    </label>
  );
}

const names = { background: "Background", text: "Text", accent: "Accent" };

function Appearance({ close }: { close: () => void }) {
  const tone = useTone();
  const saved: Palettes = useSetting("display.colors");
  const chosen = saved[tone];
  const colors = { ...defaultColors[tone], ...chosen };
  const applied = palette(colors);
  function reset() {
    const other = tone === "light" ? "dark" : "light";
    setSetting("display.colors", saved[other] ? { [other]: saved[other] } : {});
  }
  return createPortal(
    <Pop title="Colors and logo" close={close}>
      <div className="colorSettings">
        <ThemeChoice />
        <h3>{tone === "light" ? "Light" : "Dark"} colors</h3>
        {parts.map((k) => (
          <div className="pickTone" key={k}>
            <span>{names[k]}</span>
            <ChooseColor
              label={names[k]}
              color={colors[k]}
              expanded
              change={(hex) =>
                setSetting("display.colors", {
                  ...saved,
                  [tone]: { ...chosen, [k]: hex },
                })
              }
            />
          </div>
        ))}
        {applied.ink !== colors.text && (
          <small role="status">
            Text contrast adjusted for this background.
          </small>
        )}
        <button className="bare" disabled={!chosen} onClick={reset}>
          Reset {tone} colors
        </button>
        <LogoChoice />
        <button className="primary" onClick={close}>
          Done
        </button>
      </div>
    </Pop>,
    document.body,
  );
}

export function AppearanceSettings() {
  const [open, show] = useState(false);
  const room = useRoomPalette();
  return (
    <>
      {room && (
        <button className="bare" onClick={() => chooseTheme()}>
          Using room colors · Switch to mine
        </button>
      )}
      <Row id="display.theme">
        <ThemeChoice />
      </Row>
      <Line
        k="display.colors"
        action="Edit…"
        onClick={() => {
          chooseTheme();
          show(true);
        }}
      />
      {open && <Appearance close={() => show(false)} />}
    </>
  );
}
