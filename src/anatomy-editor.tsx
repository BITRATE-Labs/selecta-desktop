import { useState, type ReactNode } from "react";
import {
  clock,
  type Deck,
  HZ,
  type PhraseMarker,
  type PhraseOverride,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { kinds, movePhrase, reviseMarker } from "./anatomy-edits";
import { Icon } from "./icons";
import { useMarkerAudition } from "./marker-audition";

type Kind = PhraseMarker["kind"];
const sources = {
  manual: "Confirmed or edited by a DJ",
  estimated: "Estimated by counting beats",
  detected: "Detected from the audio",
  imported: "Imported from a section label",
};
const title = (k: Kind) => k[0].toUpperCase() + k.slice(1);
const options = kinds.map((k) => (
  <option key={k} value={k}>
    {title(k)}
  </option>
));

export function AnatomyEditor({
  side,
  snapshot,
  readOnly,
  loading,
  primary,
  chosen,
  review,
  deck,
  at,
  cursorAt,
  move,
  rows,
  edits,
  busy,
  canUndo,
  write,
  destination,
  notice,
  kept,
  save,
}: {
  side: Side;
  snapshot: Snapshot;
  readOnly: boolean;
  loading: boolean;
  primary?: number | null;
  chosen?: number | null;
  review?: Song["phrase_review"];
  deck: Deck;
  at: number;
  cursorAt: number;
  move: (at: number) => void;
  rows: PhraseMarker[];
  edits: PhraseOverride[];
  busy: boolean;
  canUndo: boolean;
  write: (next?: PhraseOverride[], primary?: number | null) => Promise<void>;
  destination: ReactNode;
  notice: string;
  kept: (at: number) => boolean;
  save: (at: number, name: string) => void;
}) {
  const [kind, setKind] = useState<Kind>("phrase");
  const { listenButton, route } = useMarkerAudition(
    side,
    snapshot,
    deck.marks.bpm,
    move,
  );
  const beat = deck.marks.bpm > 0 ? (60 * HZ) / deck.marks.bpm : 0;
  const occupied = rows.some(
    (row) => row.at <= at && at <= (row.bass_at ?? row.at),
  );
  function revise(row: PhraseMarker | undefined, replacement?: PhraseMarker) {
    const clear = row && row.at === chosen && replacement?.kind !== "drop";
    void write(reviseMarker(edits, row, replacement), clear ? null : undefined);
  }
  function actions(frame: number, name: string) {
    const saved = kept(frame);
    return (
      <>
        {listenButton(frame, name)}
        {!readOnly && (
          <button
            type="button"
            className="cueKeep"
            disabled={busy || saved}
            aria-label={
              (saved ? "Saved " : "Save ") +
              name +
              " at " +
              clock(frame, true) +
              " as a cue"
            }
            data-hint="Copy this position once. Later marker edits leave the cue in place."
            onClick={() => save(frame, name)}
          >
            <Icon name={saved ? "check" : "plus"} />
            {saved ? "Saved" : "Save cue"}
          </button>
        )}
      </>
    );
  }
  if (loading)
    return (
      <div className="editorEmpty" role="status">
        Loading phrase markers...
      </div>
    );
  return (
    <>
      {!readOnly && (
        <div className="phraseTools">
          <select
            aria-label="Section to mark"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {options}
          </select>
          <button
            type="button"
            className="primary"
            disabled={busy || occupied}
            onClick={() => {
              move(at);
              revise(undefined, { at, kind, origin: "manual" });
            }}
          >
            <Icon name="plus" /> Mark here
          </button>
          <button
            type="button"
            disabled={busy || !canUndo}
            onClick={() => void write()}
          >
            Undo
          </button>
          <button
            type="button"
            disabled={busy || (!edits.length && chosen == null)}
            onClick={() => void write([], null)}
            data-hint="Restore detected phrases for this track"
          >
            Reset phrases
          </button>
        </div>
      )}
      <div className="cueListenRoute">
        {route}
        {notice && <span role="status">{notice}</span>}
        {readOnly ? (
          <span>Shared markers are read-only</span>
        ) : (
          <label>Save as {destination}</label>
        )}
      </div>
      <div className="editorEntries phraseEntries">
        {review?.map((anchor, index) => (
          <div className="phraseRow" key={index}>
            <button
              type="button"
              className="bare"
              onClick={() => move(anchor.at)}
            >
              {clock(anchor.at, true)} {title(anchor.kind ?? "phrase")}
            </button>
            <small>
              Review this edit. No unique matching marker was found.
            </small>
          </div>
        ))}
        {!rows.length && (
          <div className="editorEmpty">
            {readOnly
              ? "No shared phrase markers."
              : "Pick a point on the waveform to mark a phrase."}
          </div>
        )}
        {rows.map((row, i) => {
          const moved =
            !readOnly && movePhrase(edits, rows, i, at, beat, deck.length);
          const label = "phrase " + (i + 1) + " at " + clock(row.at, true);
          const next = rows[i + 1]?.at ?? deck.length;
          const manual = row.origin === "manual";
          const bass = row.bass_at;
          return (
            <div key={row.at}>
              <div
                className="editorEntry phraseRow"
                data-active={
                  row.at <= cursorAt && cursorAt < next && cursorAt !== bass
                }
                data-drop={row.kind === "drop"}
                data-frame={row.at}
                data-bass="false"
              >
                <button
                  type="button"
                  className="bare editorShow"
                  data-hint={sources[row.origin]}
                  aria-label={"Show " + label + ". " + sources[row.origin]}
                  onClick={() => move(row.at)}
                >
                  <span
                    className="phraseDiamond"
                    data-confirmed={manual}
                    aria-hidden="true"
                  />
                  <strong>P{i + 1}</strong>
                  <time>{clock(row.at, true)}</time>
                </button>
                <select
                  aria-label={"Section for " + label}
                  value={row.kind}
                  disabled={busy || readOnly}
                  onChange={(e) =>
                    revise(row, {
                      at: row.at,
                      kind: e.target.value as Kind,
                      origin: "manual",
                    })
                  }
                >
                  {options}
                </select>
                <small>
                  {beat > 0 &&
                    Math.round(((next - row.at) / beat) * 10) / 10 + " beats"}
                </small>
                {!readOnly && (
                  <>
                    {!manual && (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={"Confirm " + label}
                        onClick={() =>
                          revise(row, { ...row, origin: "manual" })
                        }
                      >
                        Confirm
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy || !moved}
                      aria-label={"Move " + label + " to " + clock(at, true)}
                      data-hint="Move this marker to the waveform cursor, keeping its bass delay"
                      onClick={() => {
                        if (moved) {
                          void write(
                            moved,
                            row.at === primary ? at : undefined,
                          );
                          move(at);
                        }
                      }}
                    >
                      Move here
                    </button>
                    {row.kind === "drop" && (
                      <button
                        type="button"
                        disabled={
                          busy || at <= row.at || at >= next || at === bass
                        }
                        data-hint="Mark the selected position as the first bass hit"
                        onClick={() =>
                          revise(row, { ...row, origin: "manual", bass_at: at })
                        }
                      >
                        Set bass
                      </button>
                    )}
                  </>
                )}
                {row.kind === "drop" &&
                  (row.at === primary ? (
                    <strong className="primaryDrop">Primary</strong>
                  ) : (
                    !readOnly && (
                      <button
                        type="button"
                        disabled={busy}
                        data-hint="Confirm this drop and use it for countdowns and alignment"
                        aria-label={"Make " + label + " the primary drop"}
                        onClick={() =>
                          void write(
                            manual
                              ? edits
                              : reviseMarker(edits, row, {
                                  ...row,
                                  origin: "manual",
                                }),
                            row.at,
                          )
                        }
                      >
                        Make primary
                      </button>
                    )
                  ))}
                {actions(row.at, title(row.kind))}
                {!readOnly && (
                  <button
                    className="bare"
                    type="button"
                    disabled={busy}
                    aria-label={"Remove " + label}
                    onClick={() => revise(row)}
                  >
                    <Icon name="close" />
                  </button>
                )}
              </div>
              {bass != null && (
                <div
                  className="editorEntry phraseRow"
                  data-bass="true"
                  data-frame={bass}
                  data-active={cursorAt === bass}
                >
                  <button
                    type="button"
                    className="bare editorShow"
                    onClick={() => move(bass)}
                  >
                    <strong>Bass</strong>
                    <time>{clock(bass, true)}</time>
                  </button>
                  <small>
                    {beat > 0 &&
                      Math.round(((bass - row.at) / beat) * 100) / 100 +
                        " beats later"}
                  </small>
                  {actions(bass, "Bass")}
                  {!readOnly && (
                    <button
                      type="button"
                      className="bare"
                      disabled={busy}
                      aria-label={"Clear bass for " + label}
                      onClick={() =>
                        revise(row, {
                          at: row.at,
                          kind: row.kind,
                          origin: "manual",
                        })
                      }
                    >
                      <Icon name="close" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
