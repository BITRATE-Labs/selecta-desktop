import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { send } from "./api";
import { DMX_CONTROLS, DMX_PALETTES, type DmxState } from "./dmx";
import {
  LightingControls,
  LightingPicker,
  readProfile,
} from "./lighting-controls";
import { fitsProfile, type LightingProfile } from "./lighting-profile";
import {
  hasLighting,
  LightingSession,
  readLooks,
  saveLooks,
} from "./lighting-session";
import { browserStage } from "./stage-live-adapter";
import type { VisualDesk } from "./visuals-control";
import { localStorage } from "./window-storage";
import "./lighting-panel.css";

async function publish(state: DmxState | null) {
  if (browserStage) browserStage.lighting = state ?? undefined;
  else await send("visuals", { action: "dmx", state });
}

export function useLighting({ venue, program, base, loaded }: VisualDesk) {
  const [session] = useState(() => new LightingSession(publish));
  const on = useSyncExternalStore(session.subscribe, session.active);
  const scene = program?.layout;
  const compatible = useMemo(
    () => !!base && loaded && venue === "orbit" && hasLighting(scene),
    [base, loaded, scene, venue],
  );
  useEffect(() => {
    if (!compatible) session.stop();
    window.addEventListener("pagehide", session.stop);
    return () => {
      window.removeEventListener("pagehide", session.stop);
      session.stop();
    };
  }, [session, compatible]);
  return { session, on, compatible };
}

function Looks({
  session,
  patch,
}: {
  session: LightingSession;
  patch?: LightingProfile;
}) {
  const [saved, setSaved] = useState(() => {
    try {
      return readLooks(localStorage);
    } catch {
      return undefined;
    }
  });
  const [name, setName] = useState("");
  const [removing, remove] = useState("");
  const [error, setError] = useState(false);
  if (!saved)
    return <span role="alert">Couldn’t read saved lighting looks.</span>;
  const title = name.trim();
  const duplicate = saved.some(
    (item) => item.name.toLowerCase() === title.toLowerCase(),
  );
  function save(next: ReturnType<typeof readLooks>) {
    try {
      saveLooks(localStorage, next);
      setSaved(next);
      setName("");
      remove("");
      setError(false);
    } catch {
      setError(true);
    }
  }
  return (
    <div className="lightingLooks">
      <h3>Saved looks</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (title && !duplicate)
            save([...saved, { name: title, values: session.read().values }]);
        }}
      >
        <input
          aria-label="Look name"
          placeholder="Look name"
          value={name}
          maxLength={48}
          onChange={(event) => setName(event.target.value)}
        />
        <button disabled={!title || duplicate}>Save look</button>
      </form>
      {duplicate && <span role="status">Choose a different name.</span>}
      {error && <span role="alert">Couldn’t save the lighting looks.</span>}
      {saved.map((look) => {
        const fits = fitsProfile(look.values.overrides, patch);
        return (
          <div className="lightingSaved" key={look.name}>
            {removing === look.name ? (
              <>
                <span>Delete “{look.name}”?</span>
                <button onClick={() => remove("")}>Cancel</button>
                <button onClick={() => save(saved.filter((l) => l !== look))}>
                  Delete
                </button>
              </>
            ) : (
              <>
                <button
                  disabled={!fits}
                  data-hint={
                    fits
                      ? undefined
                      : "Load the matching lighting profile to use this look."
                  }
                  onClick={() => session.recall(look.values)}
                >
                  <Swatch index={look.values.theme} />
                  {look.name}
                  {!fits && " (profile needed)"}
                </button>
                <button
                  aria-label={"Delete " + look.name}
                  onClick={() => remove(look.name)}
                >
                  ×
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Swatch({ index }: { index: number }) {
  const [a, b] = DMX_PALETTES[index].colors;
  return (
    <i
      aria-hidden="true"
      style={{
        background: "linear-gradient(115deg," + a + " 50%," + b + " 50%)",
      }}
    />
  );
}

export function LightingPanel({
  session,
  compatible,
}: ReturnType<typeof useLighting>) {
  const { values, error } = useSyncExternalStore(
    session.subscribe,
    session.read,
  );
  const [patch, replace] = useState(readProfile);
  const [expanded, expand] = useState(false);
  const fits = fitsProfile(values.overrides, patch);
  return (
    <section
      className="vjRight lightingDesk"
      aria-label="Orbit lighting"
      data-agent-secret
    >
      <div className="lightingHeader">
        <strong>Orbit lighting</strong>
        <button
          className={values.enabled ? "lightingStop" : "vjTake"}
          disabled={(!compatible || !fits) && !values.enabled}
          onClick={(event) => {
            if (values.enabled) session.stop();
            else if (event.nativeEvent.isTrusted) session.start();
          }}
        >
          {values.enabled ? "Stop DMX" : "Send DMX"}
        </button>
      </div>
      <p role="status">
        {!compatible
          ? "Take an Orbit layout to send lighting with the video."
          : values.enabled
            ? "Sending with Orbit video. Check DMX Lock in the world."
            : "Choose DMX on the world’s lighting desk, then send these controls with the Orbit video."}
      </p>
      {error && <span role="alert">{error}</span>}
      {!fits && (
        <div role="alert">
          These controls need their original lighting profile.{" "}
          <button onClick={() => session.adjust({ overrides: undefined })}>
            Release overrides
          </button>
        </div>
      )}
      <LightingPicker
        session={session}
        patch={patch}
        replace={replace}
        expanded={expanded}
        expand={expand}
      />
      {patch && expanded && fits ? (
        <LightingControls key={patch.id} patch={patch} session={session} />
      ) : (
        <>
          {DMX_CONTROLS.map(({ key, label, options }) =>
            options ? (
              <fieldset key={key}>
                <legend>{label}</legend>
                <div
                  className={
                    key === "theme" ? "lightingPalette" : "lightingOptions"
                  }
                >
                  {options.map((option, i) => (
                    <button
                      key={option}
                      aria-pressed={values[key] === i}
                      onClick={() => session.adjust({ [key]: i })}
                    >
                      {key === "theme" && <Swatch index={i} />}
                      {option}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : (
              <label key={key}>
                {label}
                <input
                  type="range"
                  aria-label={label}
                  min={0}
                  max={255}
                  value={values[key]}
                  aria-valuetext={Math.round((values[key] * 100) / 255) + "%"}
                  onChange={(e) =>
                    session.adjust({ [key]: e.target.valueAsNumber })
                  }
                />
                <span>{Math.round((values[key] * 100) / 255)}%</span>
              </label>
            ),
          )}
          <p>
            Levels scale the banks enabled in the world. Use Rig Cut in the
            world to stop beams and lasers.
          </p>
        </>
      )}
      <Looks session={session} patch={patch} />
    </section>
  );
}
