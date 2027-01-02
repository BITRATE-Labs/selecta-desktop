import { useState } from "react";
import { type PhraseMarker, type Song, clock } from "./api";
import { label, markers, type Marker } from "./markers";
import { changeMarker, memoryEdit, newMarker, original } from "./marker-edits";
import { MarkerFlag } from "./marker-flag";
import { kinds, type MarkerDraft } from "./anatomy-edits";
import { type Change, revisePhrase } from "./marker-actions";
import { cueRemoval, RemovalDialog, type Removal } from "./marker-removal";
import { Icon } from "./icons";
import { Flyout } from "./library-menus";
import "./cue-menu.css";

export type CueHit = {
  x: number;
  y: number;
  cue?: number;
  hotKey?: string;
  /** Ask at once to remove the memory cue with this key. */
  remove?: string;
  section?: number;
  parent?: HTMLDialogElement | null;
};
export type CueFocus = { key: string; at: number; end?: number | null };

const title = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

function describe(m: Marker) {
  const what =
    m.slot != null
      ? "Hot cue " + (m.slot + 1)
      : m.end != null
        ? "Loop"
        : m.memory
          ? "Memory cue"
          : "Note";
  return m.name ? what + " · " + label(m) : what;
}

export function CueMenu({
  hit,
  song,
  rows,
  draft,
  focus,
  save,
  close,
  fixed,
  disabled,
}: {
  hit: CueHit;
  song: Song;
  rows: PhraseMarker[];
  draft: MarkerDraft;
  focus: (item: CueFocus) => void;
  save: (change: Change, key?: string) => void;
  close: () => void;
  fixed: boolean;
  disabled: boolean;
}) {
  const [types, listTypes] = useState(false);
  const all = markers(song).filter((m) => !m.off);
  const here = all.filter(
    (m) =>
      m.at === hit.cue && (hit.hotKey === undefined || m.key === hit.hotKey),
  );
  function apply(change: Change, key?: string) {
    close();
    save(change, key);
  }
  const removalOf = (m: Marker) =>
    cueRemoval(
      song,
      m,
      hit.hotKey === undefined ? "row" : "pad",
      memoryEdit(song, m),
      (puts) => apply(puts, ""),
    );
  const [removal, ask] = useState<Removal | undefined>(() => {
    const m = here.find((m) => [m.key, m.with].includes(hit.remove ?? ""));
    return m && removalOf(m);
  });
  const phrase = rows.find(
    (p) =>
      p.at === hit.section || (p.bass_at != null && p.bass_at === hit.section),
  );
  const cueTime = hit.section ?? hit.cue;
  const memory =
    here.some((m) => m.memory) ||
    all.some((m) => m.memory && (m.at === cueTime || m.sourceAt === cueTime));
  const readOnly = "roomGrid" in song || !!song.remote;
  if (disabled || readOnly || (!here.length && !phrase)) return null;
  function open(item: CueFocus) {
    close();
    focus(item);
  }
  if (removal)
    return (
      <RemovalDialog
        request={removal}
        close={close}
        busy={disabled}
        readOnly={readOnly}
        fixedPhrases={fixed}
      />
    );
  function cue(m: Marker) {
    const name = describe(m);
    return (
      <section key={m.key}>
        <div className="cueHeadline">
          <span>{name}</span>
          <time>{clock(m.at)}</time>
        </div>
        <button
          type="button"
          className="bare"
          data-id="context-edit-cue"
          onClick={() => open({ key: "cue:" + m.key, at: m.at, end: m.end })}
        >
          <Icon name="pencil" />{" "}
          {m.memory || m.slot != null ? "Edit cue" : "Edit note"}
        </button>
        <MarkerFlag
          marker={m}
          apply={(art) => apply(changeMarker(original(song, m), { art }))}
        />
        <button
          type="button"
          className="bare removeMarker"
          data-id="context-remove-cue"
          onClick={() => ask(removalOf(m))}
        >
          <Icon name="trash" />{" "}
          {hit.hotKey !== undefined
            ? "Delete hot cue…"
            : m.memory || m.slot != null
              ? "Remove cue…"
              : "Remove note…"}
        </button>
      </section>
    );
  }
  function section(p: PhraseMarker) {
    const at = hit.section!;
    const bass = p.at !== at;
    const key = "phrase:" + p.at;
    const name = bass ? "Bass" : title(p.kind);
    return (
      <section>
        <div className="cueHeadline">
          <span>{name}</span>
          <time>{clock(at)}</time>
        </div>
        <button
          type="button"
          className="bare"
          data-id="context-edit-section"
          onClick={() => open({ key, at })}
        >
          <Icon name="pencil" /> Edit phrase
        </button>
        {fixed ? (
          <small>Save or reset the grid to edit phrases.</small>
        ) : (
          <>
            {!bass && (
              <button
                type="button"
                className="bare"
                data-id="context-section-type"
                aria-expanded={types}
                onClick={() => listTypes(!types)}
              >
                <Icon name="grid" /> Change section <Icon name="down" />
              </button>
            )}
            {types && !bass && (
              <div className="cueTypes" role="group" aria-label="Section type">
                {kinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className="bare"
                    aria-pressed={kind === p.kind}
                    disabled={kind === p.kind}
                    onClick={() =>
                      apply(
                        revisePhrase(draft, p, {
                          at: p.at,
                          kind,
                          origin: "manual",
                        }),
                        key,
                      )
                    }
                  >
                    {title(kind)}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="bare removeMarker"
              data-id="context-remove-section"
              onClick={() =>
                ask({
                  title: "Remove " + name.toLowerCase() + " marker?",
                  at,
                  phrase: true,
                  detail: bass
                    ? "The drop will stay in place."
                    : [
                        p.bass_at != null &&
                          "This also removes the bass marker.",
                        memory && "The memory cue will stay in place.",
                      ]
                        .filter(Boolean)
                        .join(" "),
                  apply: () =>
                    apply(
                      revisePhrase(
                        draft,
                        p,
                        bass
                          ? { at: p.at, kind: p.kind, origin: "manual" }
                          : undefined,
                      ),
                      "",
                    ),
                })
              }
            >
              <Icon name="trash" /> Remove {bass ? "bass marker" : "phrase"}…
            </button>
          </>
        )}
      </section>
    );
  }
  return (
    <Flyout at={hit} label="Cue actions" close={close} parent={hit.parent}>
      <div
        className="cueMenu"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {here.map(cue)}
        {phrase && section(phrase)}
        {!memory && phrase && (
          <button
            type="button"
            className="bare"
            data-id="context-add-memory"
            onClick={() => {
              const put = newMarker(cueTime);
              apply([put], "cue:" + put.key);
            }}
          >
            <Icon name="plus" /> Save memory cue
          </button>
        )}
      </div>
    </Flyout>
  );
}
