import { useState } from "react";
import { clock, type Deck, HZ } from "./api";
import { kinds, revise, saveEdits, type Edit } from "./anatomy-edits";
import type { Phrase } from "./anatomy";
import { Icon } from "./icons";

function options() {
  return kinds.map((k) => (
    <option key={k} value={k}>
      {k[0].toUpperCase() + k.slice(1)}
    </option>
  ));
}

export function AnatomyEditor({
  id,
  deck,
  at,
  move,
  rows,
  edits,
}: {
  id: string;
  deck: Deck;
  at: number;
  move: (at: number) => void;
  rows: Phrase[];
  edits: Edit[];
}) {
  const [kind, setKind] = useState<Phrase["kind"]>("phrase");
  const [history, remember] = useState<Edit[][]>([]);
  const [error, warn] = useState(false);
  const beat = deck.marks.bpm > 0 ? (60 * HZ) / deck.marks.bpm : 0;
  function write(next: Edit[], undo = false) {
    const ok = saveEdits(id, next);
    warn(!ok);
    if (ok)
      remember(undo ? history.slice(0, -1) : [...history.slice(-29), edits]);
  }
  function set(edit: Edit) {
    write(revise(edits, edit, beat));
  }
  return (
    <>
      <div className="phraseTools">
        <select
          aria-label="Section to mark"
          value={kind}
          onChange={(e) => setKind(e.target.value as Phrase["kind"])}
        >
          {options()}
        </select>
        <button
          type="button"
          className="primary"
          onClick={() => {
            move(at);
            set({ at, kind });
          }}
        >
          <Icon name="plus" />
          Mark here
        </button>
        <button
          type="button"
          disabled={!history.length}
          onClick={() => write(history[history.length - 1], true)}
        >
          Undo
        </button>
        <button
          type="button"
          disabled={!edits.length}
          onClick={() => write([])}
          data-hint="Restore detected phrases for this track"
        >
          Reset phrases
        </button>
        {error && (
          <span role="alert" className="bad">
            Couldn't save this edit on this device.
          </span>
        )}
      </div>
      <div className="editorEntries phraseEntries">
        {!rows.length && (
          <div className="editorEmpty">
            Pick a point on the waveform to mark a phrase.
          </div>
        )}
        {rows.map((row, i) => {
          const label = "phrase " + (i + 1) + " at " + clock(row.at, true);
          const next = rows[i + 1]?.at ?? deck.length;
          return (
            <div
              key={row.at}
              className="editorEntry phraseRow"
              data-active={row.at <= at && at < next}
              data-drop={row.kind === "drop"}
            >
              <button
                type="button"
                className="bare"
                aria-label={"Show " + label}
                onClick={() => move(row.at)}
              >
                <strong>P{i + 1}</strong>
                <time>{clock(row.at, true)}</time>
              </button>
              <select
                aria-label={"Section for " + label}
                value={row.kind}
                onChange={(e) =>
                  set({ at: row.at, kind: e.target.value as Phrase["kind"] })
                }
              >
                {options()}
              </select>
              <small>
                {beat > 0 &&
                  Math.round(((next - row.at) / beat) * 10) / 10 + " beats"}
                {row.inferred && " · Estimated"}
              </small>
              {row.kind === "drop" && (
                <button
                  type="button"
                  disabled={at <= row.at || at >= next}
                  data-hint="Mark the selected position as the first bass hit"
                  onClick={() => set({ at: row.at, kind: "drop", bass: at })}
                >
                  {row.bass && beat
                    ? "Bass +" +
                      Math.round(((row.bass - row.at) / beat) * 100) / 100
                    : "Set bass"}
                </button>
              )}
              <button
                className="bare"
                type="button"
                aria-label={"Remove " + label}
                onClick={() => set({ at: row.at, kind: "remove" })}
              >
                <Icon name="close" />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
