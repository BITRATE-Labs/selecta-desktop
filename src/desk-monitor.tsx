import { useId, type ReactNode } from "react";
import { send, complain, type Frame } from "./api";
import { browserMusic } from "./browser-music";
import { on } from "./flags";
import { Icon } from "./icons";
import { setSetting, useSetting } from "./settings-store";
import { MonitorPane } from "./monitor-pane";
import { Spectrum } from "./sound-curve";

const sources = ["master", "visuals"] as const;
const sides = ["off", "left", "right"] as const;
type Source = (typeof sources)[number];
type Side = (typeof sides)[number];
const name = { master: "Master", visuals: "Live visuals" };
const label = { off: "Off", left: "Left", right: "Right" };
const arrangements: Record<string, string> = {
  "side-by-side": "Side by side",
  "master-above": "Master above",
  "visuals-above": "Live visuals above",
};

// Keep the original five settings intact. Both monitors can share a side.
const docks: (Record<Source, Side> & { value: string })[] = [
  { value: "off", master: "off", visuals: "off" },
  { value: "left", master: "off", visuals: "left" },
  { value: "right", master: "off", visuals: "right" },
  { value: "bars", master: "right", visuals: "off" },
  { value: "bars-left", master: "left", visuals: "off" },
  { value: "both-left", master: "left", visuals: "left" },
  { value: "both-right", master: "right", visuals: "right" },
  { value: "master-left-visuals-right", master: "left", visuals: "right" },
  { value: "visuals-left-master-right", master: "right", visuals: "left" },
];
const positions = (value: string) =>
  docks.find((d) => d.value === value) ?? docks[0];

export const showsProgram = (dock: string) => positions(dock).visuals !== "off";

function useDock() {
  const dock = positions(useSetting("visuals.dock"));
  const layout = useSetting("visuals.monitorLayout");
  const paired = on("stage") && dock.master !== "off" && dock.visuals !== "off";
  const together = paired && dock.master === dock.visuals;
  const place = (source: Source, side: Side) => {
    const next = { ...dock, [source]: side };
    const choice = docks.find(
      (d) => d.master === next.master && d.visuals === next.visuals,
    );
    if (choice && choice !== dock) setSetting("visuals.dock", choice.value);
  };
  return { dock, place, layout, paired, together };
}

export function MonitorPicker({ inVisuals = false }: { inVisuals?: boolean }) {
  const { dock, place, layout, together } = useDock();
  const id = useId();
  if (browserMusic.selectaFiles) return null;
  const available = sources.filter((s) => s === "master" || on("stage"));
  const status = [
    ...available.map((s) => name[s] + " " + dock[s]),
    ...(together ? [arrangements[layout]] : []),
  ].join(" · ");
  function pick(source: Source, side: Side) {
    place(source, side);
    // Only an explicit request for a new picture starts the local Stage.
    // Moving it, restoring settings or editing the other side never does.
    if (
      !inVisuals &&
      source === "visuals" &&
      dock.visuals === "off" &&
      side !== "off"
    ) {
      void send("stage", { enable: true }).then(
        () => window.dispatchEvent(new Event("stage-change")),
        complain,
      );
    }
  }
  return (
    <>
      <button
        type="button"
        className="bare monitorPicker"
        aria-label="Waveform monitors"
        aria-description={status}
        aria-haspopup="dialog"
        data-hint={"Waveform monitors · " + status}
        popoverTarget={id}
      >
        {available.map((source) => (
          <i
            key={source}
            className={dock[source] !== "off" ? "active" : undefined}
          >
            <Icon
              name={source === "master" ? "signal" : "computer"}
              size={14}
            />
          </i>
        ))}
        <span>Monitors</span>
        <Icon name="down" size={12} />
      </button>
      <div
        id={id}
        popover="auto"
        className="monitorOptions"
        role="dialog"
        aria-label="Waveform monitors"
        onToggle={(e) => {
          if (e.currentTarget.matches(":popover-open"))
            e.currentTarget
              .querySelector<HTMLButtonElement>('[aria-pressed="true"]')
              ?.focus({ preventScroll: true });
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <b>Waveform monitors</b>
        {available.map((source) => (
          <div key={source} role="group" aria-label={name[source]}>
            <span>{name[source]}</span>
            {sides.map((side) => (
              <button
                type="button"
                key={side}
                aria-pressed={dock[source] === side}
                data-id={"monitor-" + source + "-" + side}
                onClick={() => pick(source, side)}
              >
                {label[side]}
              </button>
            ))}
          </div>
        ))}
        {together && (
          <label>
            Layout
            <select
              aria-label="Monitor layout"
              data-id="monitor-layout"
              value={layout}
              onChange={(e) =>
                setSetting("visuals.monitorLayout", e.currentTarget.value)
              }
            >
              {Object.entries(arrangements).map(([value, title]) => (
                <option key={value} value={value}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </>
  );
}

/** Changing columns or row order never remounts the picture or graph. */
export function WaveMonitor(props: { view: Frame } | { children: ReactNode }) {
  const { dock, place, layout, paired, together } = useDock();
  const source = "view" in props ? "master" : "visuals";
  const side = dock[source];
  if (browserMusic.selectaFiles || side === "off") return null;
  const other = side === "left" ? "right" : "left";
  const row =
    together && layout !== "side-by-side"
      ? layout === source + "-above"
        ? "top"
        : "bottom"
      : undefined;
  return (
    <MonitorPane
      source={source}
      label={name[source]}
      side={side}
      paired={paired}
      row={row}
    >
      {"view" in props ? (
        <Spectrum view={props.view} bus="master" compact />
      ) : (
        <div className="monitorPicture">{props.children}</div>
      )}
      <div className="monitorTools">
        <button
          aria-label={"Move " + name[source].toLowerCase() + " " + other}
          onClick={() => place(source, other)}
        >
          <Icon name="swap" size={15} />
        </button>
        <button
          aria-label={"Hide " + name[source].toLowerCase()}
          onClick={() => place(source, "off")}
        >
          <Icon name="close" size={15} />
        </button>
      </div>
    </MonitorPane>
  );
}
