import { ListenerDestination } from "./visual-stream";
import type { VisualDesk } from "./visuals-control";
import "./visual-scene-controls.css";

const presets = [
  ["live", "Live"],
  ["starting-soon", "Starting soon"],
] as const;

export function SceneControls({ desk }: { desk: VisualDesk }) {
  const { scene, pending, listener } = desk;
  const stream = desk.draft.streamPreset && !listener.layerCode;
  const switches = [
    ["room", "Room link", "Show the public room link"],
    ["waveforms", "All waveforms", "Show or hide all waveforms together"],
    ["djs", "DJs", "Show who is on stage"],
    [
      "logo",
      "Logo",
      desk.library.data.logo?.src ? "Show your logo" : "Show the Selecta mark",
    ],
    [
      "ticker",
      "Last track ticker",
      "Scroll the last track after it leaves the mix",
    ],
    ["startingSoon", "Starting soon text", "Show the Starting soon message"],
  ] as const;
  return (
    <section className="vjSceneControls" aria-label="Preview scene">
      <div className="vjScenePresets">
        <strong>Scene</strong>
        {presets.map(([preset, label]) => (
          <button
            key={preset}
            type="button"
            data-id={"scene-" + preset}
            aria-pressed={scene.preset === preset}
            disabled={pending}
            onClick={() => scene.apply(preset)}
          >
            {label}
          </button>
        ))}
        <small>Preview until Take</small>
      </div>
      <div className="vjSceneSwitches">
        {switches.map(([key, label, hint]) => {
          const reason = scene.disabled[key];
          return (
            <label
              key={key}
              data-hint={reason ?? hint}
              data-agent-secret={key === "room" || undefined}
            >
              <input
                type="checkbox"
                role="switch"
                data-id={
                  key === "room" && stream ? "stream-listener" : "scene-" + key
                }
                aria-description={reason ?? hint}
                disabled={pending || !!reason}
                checked={scene.visible[key]}
                onChange={(event) => scene.toggle(key, event.target.checked)}
              />
              {label}
            </label>
          );
        })}
      </div>
      {stream && !listener.available && <small>Public rooms only</small>}
      <ListenerDestination desk={desk} />
    </section>
  );
}
