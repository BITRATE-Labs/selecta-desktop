import type { ReactNode } from "react";
import { send, complain } from "./api";
import { browserMusic } from "./browser-music";
import { on } from "./flags";
import { Icon } from "./icons";
import { setSetting, useSetting } from "./settings-store";
import { Spectrum } from "./sound-curve";

type Mode = "off" | "bars" | "visuals";
const label = { off: "Off", bars: "Bars", visuals: "Visuals" };
const hint = {
  off: "Hide the waveform monitor",
  bars: "Master spectrum",
  visuals: "Live Selecta picture before OBS overlays",
};

export const showsProgram = (dock: string) =>
  dock === "left" || dock === "right";

function useDock() {
  const dock = useSetting("visuals.dock");
  const left = dock === "left" || dock === "bars-left";
  const mode: Mode =
    dock === "off" ? "off" : showsProgram(dock) ? "visuals" : "bars";
  const place = (next: Mode, swap = false) => {
    const side = (swap ? !left : left) ? "left" : "right";
    const value = {
      off: "off",
      visuals: side,
      bars: side === "left" ? "bars-left" : "bars",
    };
    setSetting("visuals.dock", value[next]);
    // Like opening Visuals, enable just the local Stage on an explicit click.
    // Never start a stream or take a draft live for a monitor.
    if (next === "visuals" && !swap) {
      void send("stage", { enable: true }).then(
        () => window.dispatchEvent(new Event("stage-change")),
        complain,
      );
    }
  };
  return { mode, place, side: left ? "left" : "right" };
}

export function MonitorPicker() {
  const { mode, place } = useDock();
  if (browserMusic.selectaFiles) return null;
  return (
    <div role="group" aria-label="Waveform monitor" className="monitorPicker">
      {(["off", "bars", "visuals"] as Mode[])
        .filter((m) => m !== "visuals" || on("stage"))
        .map((m) => (
          <button
            key={m}
            className="bare"
            aria-label={hint[m]}
            data-hint={hint[m]}
            aria-pressed={m === mode}
            data-id={"monitor-" + m}
            onClick={() => place(m)}
          >
            <Icon
              name={
                m === "off" ? "close" : m === "bars" ? "signal" : "computer"
              }
              size={14}
            />
            <span>{label[m]}</span>
          </button>
        ))}
    </div>
  );
}

/** The waveform lanes give up one column. Each source runs only while visible. */
export function WaveMonitor({ children }: { children?: ReactNode }) {
  const { mode, place, side } = useDock();
  const source = children ? "visuals" : "bars";
  if (browserMusic.selectaFiles || mode !== source) return null;
  return (
    <div className={"deckProgram " + side}>
      {children ?? <Spectrum phones={false} bars />}
      <div className="monitorTools">
        <button
          aria-label="Swap monitor side"
          onClick={() => place(mode, true)}
        >
          <Icon name="swap" size={15} />
        </button>
        <button aria-label="Hide monitor" onClick={() => place("off")}>
          <Icon name="close" size={15} />
        </button>
      </div>
    </div>
  );
}
