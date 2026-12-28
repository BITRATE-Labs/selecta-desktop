import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { Pop } from "./pop";
import {
  transitions,
  glitches,
  takeBeats,
  sceneBeats,
  TWIN,
  type SceneMix,
} from "./shader/scene-mix";
import type { VisualDesk } from "./visuals-control";
import "./visual-transitions.css";

type Group = "transitions" | "glitches";
type Sample = { group: Group; id: number; name: string };
const fadeLabel = (beats: number) =>
  !beats
    ? "Cut"
    : "Fade · " +
      (beats === 0.5 ? "½" : beats) +
      (beats <= 1 ? " beat" : " beats");

function TryEffect({ sample, beats }: { sample?: Sample; beats?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [status, set] = useState("");
  useEffect(() => {
    const canvas = ref.current;
    if (!sample || !canvas) return;
    const request = new AbortController();
    set("Preparing preview");
    void import("./shader/try-mix")
      .then(({ tryMix }) =>
        tryMix(canvas, sample, beats ?? 2, request.signal, () => set("")),
      )
      .catch(() => {
        if (!request.signal.aborted) set("Preview needs WebGL 2");
      });
    return () => request.abort();
  }, [sample, beats]);
  return (
    <div className="vjSample">
      <canvas
        ref={ref}
        width={320}
        height={180}
        aria-label={sample?.name ?? "Effect preview"}
      />
      <span role="status">
        {sample ? status || sample.name : "Play an effect to preview it here"}
      </span>
    </div>
  );
}

function Choices({
  group,
  mix,
  set,
  play,
  playing,
}: {
  group: Group;
  mix: SceneMix;
  set: (mix: SceneMix) => void;
  play: (sample: Sample) => void;
  playing?: Sample;
}) {
  const items = group === "transitions" ? transitions : glitches;
  const title = group === "transitions" ? "Scene transitions" : "Glitches";
  const all = items.map(([id]) => id),
    enabled = mix[group] ?? all;
  function change(ids: number[]) {
    const next = { ...mix };
    if (ids.length === all.length) delete next[group];
    else next[group] = all.filter((id) => ids.includes(id));
    set(next);
  }
  return (
    <section role="group" aria-label={title}>
      <div className="vjChoiceHead">
        <strong>{title}</strong>
        <button
          disabled={enabled.length === all.length}
          onClick={() => change(all)}
        >
          All
        </button>
        <button disabled={!enabled.length} onClick={() => change([])}>
          None
        </button>
      </div>
      {items.map(([id, name]) => {
        const on = enabled.includes(id);
        return (
          <div className="vjChoice" key={id}>
            <button
              aria-label={"Preview " + name}
              data-playing={playing?.group === group && playing.id === id}
              onClick={() => play({ group, id, name })}
            >
              <Icon name="play" size={14} />
              {name}
              {id === TWIN && <small>Two decks</small>}
            </button>
            <button
              role="switch"
              aria-label={"Include " + name}
              aria-checked={on}
              onClick={() =>
                change(on ? enabled.filter((k) => k !== id) : [...enabled, id])
              }
            >
              {on ? "On" : "Off"}
            </button>
          </div>
        );
      })}
    </section>
  );
}

function MixDialog({ desk, close }: { desk: VisualDesk; close: () => void }) {
  const { draft, edit } = desk;
  const [mix, set] = useState<SceneMix>(draft.sceneMix ?? {});
  const [sample, play] = useState<Sample>();
  const args = { mix, set, play, playing: sample };
  function timing(field: "beats" | "takeBeats", value: number, normal: number) {
    const next = { ...mix };
    if (value === normal) delete next[field];
    else next[field] = value;
    set(next);
  }
  function apply() {
    const next = { ...draft };
    if (Object.keys(mix).length) next.sceneMix = mix;
    else delete next.sceneMix;
    if (JSON.stringify(next.sceneMix) !== JSON.stringify(draft.sceneMix))
      edit({ draft: next });
    close();
  }
  return (
    <Pop title="Transitions & glitches" close={close}>
      <div className="vjChoices">
        <div className="vjChoiceColumns">
          <label>
            Take between layouts
            <select
              value={mix.takeBeats ?? 1}
              onChange={(e) => timing("takeBeats", Number(e.target.value), 1)}
            >
              {takeBeats.map((n) => (
                <option key={n} value={n}>
                  {fadeLabel(n)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Director transition length
            <select
              value={mix.beats ?? 0}
              onChange={(e) => timing("beats", Number(e.target.value), 0)}
            >
              <option value={0}>Auto · Follow the music</option>
              {sceneBeats.map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? "beat" : "beats"}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>
          The Director picks from enabled effects. Turn off all transitions for
          a cut.
        </p>
        <div className="vjChoiceColumns">
          <Choices group="transitions" {...args} />
          <div>
            <Choices group="glitches" {...args} />
            <TryEffect sample={sample} beats={mix.beats} />
          </div>
        </div>
        <div className="vjChoiceActions">
          <button onClick={() => set({})}>Reset</button>
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={apply} disabled={desk.pending}>
            Apply to Preview
          </button>
        </div>
      </div>
    </Pop>
  );
}

export function TransitionControls({ desk }: { desk: VisualDesk }) {
  const [open, set] = useState(false);
  return (
    <>
      <button
        type="button"
        data-agent="visuals.transitions"
        aria-haspopup="dialog"
        disabled={desk.pending}
        onClick={() => set(true)}
      >
        Transitions & glitches{" "}
        <small>{fadeLabel(desk.draft.sceneMix?.takeBeats ?? 1)}</small>
      </button>
      {open && <MixDialog desk={desk} close={() => set(false)} />}
    </>
  );
}
