import { useLayoutEffect, useState } from "react";
import { clock, type Song } from "./api";
import { Icon } from "./icons";
import { changeMarker, original, type Put } from "./marker-edits";
import { isPlace } from "./marker-spots";
import type { Marker } from "./markers";
import { Pop } from "./pop";

type Part = "memory" | "pad" | "both";
export type Removal = {
  title: string;
  at: number;
  detail: string;
  pad?: number;
  phrase?: boolean;
  apply: (part: Part) => void;
};

function cueType(m: Marker) {
  if (isPlace(m)) return "note";
  if (m.end != null || m.kind === "loop") return "loop";
  if (m.kind === "load") return "load cue";
  if (m.memory) return "memory cue";
  return "hot cue";
}

function removalDetail(m: Marker, imported: boolean, keepNote: boolean) {
  if (imported) return "You can restore this in Hidden cues.";
  if (keepNote) return "Your note will stay here.";
  return m.note && !isPlace(m) ? "This also removes the attached note." : "";
}

// A paired import has two keys. A local cue has two assignments on one key.
// Retain notes when removing the last assignment from the row.
export function cueRemoval(
  song: Song,
  m: Marker,
  mode: "row" | "card" | "memory" | "pad",
  memory: Put[] | undefined,
  remove: (puts: Put[]) => void,
): Removal {
  const saved = original(song, m);
  const keepNote = !!(m.note || m.hover) && !isPlace(m) && mode !== "card";
  const imported = m.imported && !isPlace(m);
  const pair = m.slot != null && m.memory && (!imported || !!m.with);
  const choose = pair && mode === "row";
  const type = mode === "memory" ? "memory cue" : pair ? "cues" : cueType(m);
  const title =
    mode === "pad"
      ? "Delete hot cue " + (m.slot! + 1) + "?"
      : "Remove " + type + "?";
  const detail =
    mode === "pad" && pair
      ? "The memory cue stays here."
      : removalDetail(m, imported, keepNote);
  const apply = (part: Part) => {
    if (part === "memory" && memory) return remove(memory);
    if (imported) {
      const selected =
        part === "both" || !pair
          ? saved
          : saved.filter((p) => p.key === (part === "memory" ? m.with : m.key));
      return remove(changeMarker(selected, { hidden: true }));
    }
    if (pair && part !== "both")
      return remove(
        changeMarker(
          saved,
          part === "memory" ? { memory: false } : { pad: null },
        ),
      );
    if (keepNote)
      return remove(changeMarker(saved, { pad: null, memory: false }));
    remove([{ ...saved[0], now: null }]);
  };
  return {
    title,
    at: m.at,
    detail,
    pad: choose ? m.slot! + 1 : undefined,
    apply: (part) => {
      if (mode === "pad") return apply("pad");
      if (choose) return apply(part);
      const memoryOnly =
        mode === "memory" || (mode === "row" && memory && !pair);
      apply(memoryOnly ? "memory" : "both");
    },
  };
}

export function CueRowAction({
  marker: m,
  memory,
  busy,
  ask,
  restore,
}: {
  marker: Marker;
  memory?: Put[];
  busy: boolean;
  ask: () => void;
  restore: () => void;
}) {
  if (m.off === "covered") return null;
  const type = m.memory && m.slot != null ? "cues" : cueType(m);
  const id = memory ? "memory-" + memory[0].key : "cue-" + m.key;
  if (m.off === "hidden")
    return (
      <button
        type="button"
        className="bare memoryAction"
        data-id={"restore-" + id}
        data-hint={"Restore " + type}
        aria-label={"Restore " + type + " at " + clock(m.at, true)}
        disabled={busy}
        onClick={restore}
      >
        <Icon name="reset" />
      </button>
    );
  return (
    <MarkerTrash
      id={"remove-" + id}
      label={type}
      at={m.at}
      disabled={busy}
      ask={ask}
    />
  );
}

export function MarkerTrash({
  id,
  label,
  at,
  disabled,
  ask,
}: {
  id: string;
  label: string;
  at: number;
  disabled: boolean;
  ask: () => void;
}) {
  return (
    <button
      type="button"
      className="bare markerTrash"
      data-id={id}
      data-hint={"Remove " + label}
      aria-label={"Remove " + label + " at " + clock(at, true)}
      data-agent-confirm
      disabled={disabled}
      onClick={ask}
    >
      <Icon name="trash" size={15} />
    </button>
  );
}

export function RemovalDialog({
  request,
  close,
  busy,
  readOnly,
  fixedPhrases,
}: {
  request: Removal;
  close: () => void;
  busy: boolean;
  readOnly: boolean;
  fixedPhrases: boolean;
}) {
  const [memory, setMemory] = useState(true);
  const [pad, setPad] = useState(false);
  const blocked = busy || readOnly || (request.phrase && fixedPhrases);
  useLayoutEffect(() => {
    if (blocked) close();
  }, [blocked, close]);
  if (blocked) return null;
  const part = memory ? (pad ? "both" : "memory") : "pad";
  return (
    <Pop title={request.title} close={close}>
      <div className="markerRemoval">
        <time>{clock(request.at, true)}</time>
        {request.pad != null && (
          <div className="markerParts">
            <label className="check">
              <input
                type="checkbox"
                checked={memory}
                onChange={(e) => setMemory(e.target.checked)}
              />
              Memory cue
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={pad}
                onChange={(e) => setPad(e.target.checked)}
              />
              Hot cue {request.pad}
            </label>
          </div>
        )}
        {request.detail && <p>{request.detail}</p>}
        <div>
          <button
            type="button"
            className="bare"
            data-id="cancel-remove-marker"
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="button"
            className="dangerAction"
            data-id="confirm-remove-marker"
            data-agent-confirm
            disabled={!memory && !pad}
            onClick={() => {
              close();
              request.apply(part);
            }}
          >
            Remove
          </button>
        </div>
      </div>
    </Pop>
  );
}
