import { useState } from "react";
import { clock, send } from "./api";
import type { Put } from "./marker-edits";
import { Pop } from "./widgets";

export type SourceTiming = {
  bpm: number | null;
  grid: number | null;
  cue: number | null;
};
type Source = {
  name: string;
  timing: SourceTiming;
  puts: Put[];
  moved: number;
  cue_count: number;
};

function timingText({ bpm, grid, cue }: SourceTiming) {
  return [
    bpm != null && bpm + " BPM",
    grid != null && "Downbeat " + clock(grid, true),
    cue != null && "Start cue " + clock(cue, true),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function RestoreImport({
  base,
  busy,
  preview,
  saveCues,
}: {
  base: { id: string; rev: number } & (
    { side: number } | { library: boolean; from: import("./api").Marks }
  );
  busy: boolean;
  preview: (timing: SourceTiming) => void;
  saveCues: (puts: Put[]) => Promise<void>;
}) {
  const [sources, setSources] = useState<Source[]>();
  const [index, choose] = useState(0);
  const [error, warn] = useState("");
  const [reading, read] = useState(false);
  const source = sources?.[index];
  function close() {
    if (busy) return;
    setSources(undefined);
    warn("");
  }
  async function open() {
    choose(0);
    read(true);
    try {
      setSources(
        await send<Source[]>("cues", { ...base, action: "originals" }),
      );
    } catch (e) {
      warn(String(e));
      setSources([]);
    } finally {
      read(false);
    }
  }
  return (
    <>
      <button
        className="bare"
        data-id="import-originals"
        type="button"
        onClick={() => void open()}
        disabled={busy || reading}
      >
        Restore from…
      </button>
      {sources && (
        <Pop title="Restore from a linked library" close={close}>
          {sources.length > 1 && (
            <select
              aria-label="Linked library"
              value={index}
              disabled={busy}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {sources.map((s, i) => (
                <option key={s.name} value={i}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          {source ? (
            <SourceValues
              source={source}
              busy={busy}
              preview={() => {
                preview(source.timing);
                close();
              }}
              restore={() => {
                warn("");
                void saveCues(source.puts).then(close, (e) => warn(String(e)));
              }}
            />
          ) : (
            !error && (
              <p>This track is no longer linked. Refresh your library.</p>
            )
          )}
          {error && <p role="alert">{error}</p>}
        </Pop>
      )}
    </>
  );
}

function SourceValues({
  source,
  busy,
  preview,
  restore,
}: {
  source: Source;
  busy: boolean;
  preview: () => void;
  restore: () => void;
}) {
  const timing = timingText(source.timing);
  return (
    <div className="restoreSource">
      <p>
        Last import from <strong>{source.name}</strong>
      </p>
      {timing && (
        <section>
          <strong>{timing}</strong>
          <p>Review the timing on the waveform, then save or reset.</p>
          <button data-id="preview-originals" disabled={busy} onClick={preview}>
            Preview timing
          </button>
        </section>
      )}
      {source.puts.length > 0 ? (
        <section>
          <strong>Imported cues</strong>
          <p>
            Restore cue visibility, colors and pad assignments. Your notes stay
            in place.
          </p>
          {source.moved > 0 && (
            <p>
              {source.moved}{" "}
              {source.moved === 1
                ? "local pad becomes a memory cue."
                : "local pads become memory cues."}
            </p>
          )}
          <button
            disabled={busy}
            data-id="restore-imported-cues"
            data-agent-confirm
            onClick={restore}
          >
            Restore cues
          </button>
        </section>
      ) : (
        <p>
          {source.cue_count > 0
            ? "Imported cues already match."
            : "No imported cues for this track."}
        </p>
      )}
    </div>
  );
}
