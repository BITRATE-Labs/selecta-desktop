import { useState } from "react";
import { clock, type PhraseMarker } from "./api";
import {
  kinds,
  shiftMarkers,
  reviseMarker,
  type MoveScope,
  type MarkerDraft,
} from "./anatomy-edits";

export function GridPhrases({
  rows,
  edits,
  primary,
  anchor,
  at,
  beat,
  length,
  move,
  change,
  undo,
  busy,
  selection,
  select,
}: MarkerDraft & {
  rows: PhraseMarker[];
  at: number;
  beat: number;
  length: number;
  move: (at: number) => void;
  change: (draft: MarkerDraft) => void;
  undo?: () => void;
  busy: boolean;
  selection?: number;
  select: (at: number) => void;
}) {
  const [kind, setKind] = useState<PhraseMarker["kind"]>("phrase");
  const [scope, setScope] = useState<MoveScope>("one");
  const index =
    selection == null ? -1 : rows.findIndex((p) => p.at === selection);
  const row = rows[index];
  const next = rows[index + 1]?.at ?? length;
  const moved = shiftMarkers(
    { edits, primary, anchor },
    rows,
    index,
    at,
    length,
    scope,
  );
  const occupied = rows.some((p) => p.at <= at && at <= (p.bass_at ?? p.at));
  function revise(
    original?: PhraseMarker,
    replacement?: PhraseMarker,
    makePrimary = false,
  ) {
    const chosen = original?.at === primary;
    change({
      edits: reviseMarker(edits, original, replacement),
      anchor: original?.at === anchor && !replacement ? null : anchor,
      primary: makePrimary
        ? replacement!.at
        : chosen && replacement?.kind !== "drop"
          ? null
          : primary,
    });
    if (replacement) select(replacement.at);
  }
  const options = kinds.map((k) => (
    <option value={k} key={k}>
      {k[0].toUpperCase() + k.slice(1)}
    </option>
  ));
  return (
    <fieldset className="gridPhrases" disabled={busy}>
      <legend>
        Phrase markers{anchor != null ? " · Anchor " + clock(anchor, true) : ""}
      </legend>
      <select
        aria-label="Select phrase marker"
        value={row?.at ?? ""}
        onChange={(e) => {
          if (e.target.value === "") {
            select(-1);
            return;
          }
          const frame = Number(e.target.value);
          setScope("one");
          select(frame);
          move(frame);
        }}
      >
        <option value="">New marker</option>
        {rows.map((p, i) => (
          <option key={p.at} value={p.at}>
            P{i + 1} · {p.kind} · {clock(p.at, true)}
          </option>
        ))}
      </select>
      <select
        aria-label="Marker type"
        value={row?.kind ?? kind}
        onChange={(e) => {
          const value = e.target.value as PhraseMarker["kind"];
          if (row) revise(row, { at: row.at, kind: value, origin: "manual" });
          else setKind(value);
        }}
      >
        {options}
      </select>
      {row ? (
        <>
          <select
            aria-label="Move scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as MoveScope)}
          >
            <option value="one">This marker</option>
            <option value="following">Following markers</option>
            <option value="all">Entire track</option>
          </select>
          <button
            type="button"
            disabled={!moved}
            data-hint={
              scope === "following"
                ? "Move through the last marker before the next confirmed one"
                : scope === "all"
                  ? "Move every phrase marker, including confirmed ones"
                  : "Move the selected marker"
            }
            onClick={() => {
              if (moved) {
                change(moved);
                select(at);
                setScope("one");
              }
            }}
          >
            Move here
          </button>
          <button
            type="button"
            data-hint="Analyze both sides of this marker without changing the beatgrid"
            onClick={() => {
              change({
                edits:
                  row.origin === "manual"
                    ? edits
                    : reviseMarker(edits, row, row),
                primary,
                anchor: row.at,
              });
              setScope("one");
            }}
          >
            Recalculate from here
          </button>
          {at !== row.at && (
            <small>
              {moved
                ? (at - row.at > 0 ? "+" : "") +
                  Number(((at - row.at) / beat).toFixed(2)) +
                  " beats"
                : "Move would cross another marker or the track edge"}
            </small>
          )}
          {row.origin !== "manual" && (
            <button type="button" onClick={() => revise(row, row)}>
              Confirm
            </button>
          )}
          {row.kind === "drop" && (
            <>
              <button
                type="button"
                disabled={at <= row.at || at >= next || at === row.bass_at}
                onClick={() => revise(row, { ...row, bass_at: at })}
              >
                Set bass
              </button>
              {row.bass_at != null && (
                <button
                  type="button"
                  onClick={() =>
                    revise(row, {
                      at: row.at,
                      kind: row.kind,
                      origin: "manual",
                    })
                  }
                >
                  Clear bass
                </button>
              )}
              <button
                type="button"
                disabled={primary === row.at}
                onClick={() => revise(row, row, true)}
              >
                {primary === row.at ? "Primary" : "Make primary"}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              revise(row);
              select(-1);
            }}
          >
            Remove
          </button>
          <button type="button" onClick={() => select(-1)}>
            New marker
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={occupied}
          onClick={() => revise(undefined, { at, kind, origin: "manual" })}
        >
          Mark here
        </button>
      )}
      {anchor != null && (
        <button
          type="button"
          onClick={() => change({ edits, primary, anchor: null })}
        >
          Clear anchor
        </button>
      )}
      <button type="button" disabled={!undo} onClick={undo}>
        Undo marker
      </button>
    </fieldset>
  );
}
