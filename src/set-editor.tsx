import { localStorage } from "./window-storage.ts";
import { useMemo, useState } from "react";
import { type Audio, type Review, type Song, clock } from "./api";
import { clipOutput, type ClipRoute } from "./clip-output";
import { Pop } from "./widgets";
import { SetWave } from "./set-wave";
import { detectDoubles, suggestRange } from "./set-analysis";
import { type SetDraft, saveSet, overlapKey } from "./set-history";
import "./set-editor.css";

const modes = {
  Practice: "Save as practice",
  Review: "Choose pairs to recommend",
  Performance: "Mark as a set",
};
function Seconds({
  label,
  value,
  change,
  min = 1,
}: {
  label: string;
  value: number;
  change: (value: number) => void;
  min?: number;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={3600}
        defaultValue={value}
        onBlur={(e) => {
          const v = e.currentTarget.valueAsNumber;
          if (Number.isSafeInteger(v) && v >= min && v <= 3600) change(v);
          else e.currentTarget.value = String(value);
        }}
      />
      s
    </label>
  );
}
export function SetEditor({
  audio,
  meta,
  songs,
  initial,
  close,
  saved,
}: {
  audio: Audio;
  meta: Review;
  songs: Map<string, Song>;
  initial: SetDraft;
  close: () => void;
  saved: (draft: SetDraft, tracklist: boolean) => void;
}) {
  const [draft, set] = useState(initial);
  const [error, warn] = useState("");
  const output = clipOutput(audio);
  const [preview, play] = useState<
    ClipRoute & {
      start: number;
      end: number;
      tail?: boolean;
    }
  >();
  const { start, end, frames, gap, edge, minimum, mode, accepted } = draft;
  const update = (change: Partial<SetDraft>) =>
    set((old) => ({ ...old, ...change }));
  const suggestion = useMemo(
    () => suggestRange(meta.passages, frames, gap, edge),
    [meta.passages, frames, gap, edge],
  );
  const doubles = useMemo(
    () => detectDoubles(meta.passages, { start, end }, minimum),
    [meta.passages, start, end, minimum],
  );
  const selected = new Set(accepted);
  const name = (id: string) =>
    songs.get(id)?.title ||
    meta.notes?.tracks.find((t) => t.id === id)?.title ||
    "Unknown track";
  function save(tracklist: boolean) {
    try {
      const next = {
        ...draft,
        automatic: false,
        set: draft.mode === "Performance",
        verified:
          draft.start === initial.start && draft.end === initial.end
            ? draft.verified
            : undefined,
        accepted: doubles.map(overlapKey).filter((k) => selected.has(k)),
      };
      saveSet(meta.name, next, doubles, localStorage, meta.passages);
      saved(next, tracklist);
    } catch {
      warn("Couldn’t save this set. Try again.");
    }
  }
  return (
    <Pop title="Edit set" close={close} dismissal="explicit">
      <div className="setEditor">
        <div className="setToolbar">
          <strong>Set range</strong>
          <button
            disabled={start === suggestion.start && end === suggestion.end}
            onClick={() => update(suggestion)}
          >
            Use suggested {clock(suggestion.start, true)} to{" "}
            {clock(suggestion.end, true)}
          </button>
        </div>
        <details>
          <summary>Trim settings</summary>
          <div className="setParams">
            <Seconds
              label="Minimum gap"
              value={gap}
              change={(gap) => update({ gap })}
            />
            <Seconds
              label="Ignore isolated intros or outros up to"
              value={edge}
              min={0}
              change={(edge) => update({ edge })}
            />
          </div>
        </details>
        <SetWave
          output={output}
          meta={meta}
          start={start}
          end={end}
          onChange={(start, end) => update({ start, end })}
          preview={preview}
          audition={(tail) =>
            output.route && play({ start, end, tail, ...output.route })
          }
        />
        <div className="setToolbar">
          <strong>Recommendations</strong>
          <div className="joined">
            {(Object.keys(modes) as SetDraft["mode"][]).map((m) => (
              <button
                key={m}
                aria-pressed={m === mode}
                className={m === mode ? "on" : ""}
                onClick={() => update({ mode: m })}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
        <p>{modes[mode]}</p>
        <div className="setParams">
          <Seconds
            label="Minimum overlap"
            value={minimum}
            change={(minimum) => update({ minimum })}
          />
          <span>
            {doubles.length} possible{" "}
            {doubles.length === 1 ? "double" : "doubles"}
          </span>
        </div>
        {!!doubles.length && (
          <div className="setDoubles">
            {doubles.map((d) => {
              const key = overlapKey(d);
              return (
                <div key={key}>
                  <button
                    aria-label={"Preview double at " + clock(d.start)}
                    aria-description={output.label}
                    disabled={!output.route}
                    onClick={() =>
                      output.route &&
                      play({ start: d.start, end: d.end, ...output.route })
                    }
                  >
                    ▶ {clock(d.start)}
                  </button>
                  <label>
                    {mode === "Review" && (
                      <input
                        type="checkbox"
                        checked={selected.has(key)}
                        onChange={(e) =>
                          update({
                            accepted: e.target.checked
                              ? [...accepted, key]
                              : accepted.filter((k) => k !== key),
                          })
                        }
                      />
                    )}
                    <span>
                      {name(d.a)} + {name(d.b)}
                    </span>
                  </label>
                  <small>{clock(d.end - d.start)}</small>
                </div>
              );
            })}
          </div>
        )}
        {error && (
          <p role="alert" className="bad">
            {error}
          </p>
        )}
        <div className="setToolbar setActions">
          <button onClick={close}>Cancel</button>
          <button
            disabled={
              !meta.passages.some((p) => p.start < end && p.end > start)
            }
            onClick={() => save(true)}
          >
            Save and open tracklist
          </button>
          <button className="primary" onClick={() => save(false)}>
            Save set
          </button>
        </div>
      </div>
    </Pop>
  );
}
