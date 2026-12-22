import { useState } from "react";
import { clock, HZ, send, type Snapshot } from "./api";
import { Icon } from "./icons";
import { CueStyle } from "./cue-style";
import {
  EditorWave,
  EditorWindow,
  useCursor,
  type EditorProps,
} from "./editor-wave";
import { Suggestions } from "./auto-cues";
import { nearestBeat } from "./editor-time";
import { AnatomyEditor } from "./anatomy-editor";
import { useAnatomy } from "./use-anatomy";

type Change = { remove: string } | { rename: string; text: string };

export function CueList({
  i,
  d,
  song,
  close,
  snapshot,
  phrases,
}: EditorProps & { snapshot: Snapshot }) {
  const cursor = useCursor(d);
  const [name, enter] = useState("");
  const [slot, pick] = useState("");
  const [change, edit] = useState<Change>();
  const [error, warn] = useState("");
  const [pending, submitting] = useState(false);
  const [snap, toggle] = useState(false);
  const [tab, switchList] = useState<"saved" | "auto" | "anatomy">("saved");
  const editing = tab === "anatomy";
  const { rows, edits } = useAnatomy(song, d, editing);
  const suggestions = song.suggestions ?? [];
  const mine = song.mine?.cues ?? [],
    source = song.source?.cues ?? [];
  const hidden = song.mine?.hidden ?? [];
  const cues = [
    ...mine.map((c) => ({ c, imported: false })),
    ...source.map((c) => ({ c, imported: true })),
  ].sort((a, b) => a.c.at - b.c.at);
  const at = snap
    ? nearestBeat(cursor.at, d.marks.grid, (HZ * 60) / d.marks.bpm, d.length)
    : cursor.at;

  async function apply(action: string, key = "", options = {}) {
    if (pending) return;
    warn("");
    submitting(true);
    try {
      await send("cues", {
        side: i,
        id: song.id,
        rev: d.rev,
        action,
        key,
        ...options,
      });
      if (action === "go") {
        close();
        return;
      }
      if (action === "store") {
        enter("");
        pick("");
      }
      edit(undefined);
    } catch (e) {
      warn(String(e));
    } finally {
      submitting(false);
    }
  }

  return (
    <EditorWindow title="Cues and loops" i={i} song={song} close={close}>
      <div className="cueList editorCues">
        <EditorWave
          i={i}
          d={d}
          song={song}
          marks={d.marks}
          cursor={cursor}
          snap={snap}
          toggle={() => toggle(!snap)}
          phrases={phrases}
          anatomy={editing ? rows : undefined}
        />
        {!editing && (
          <form
            className="editorAdd"
            onSubmit={(e) => {
              e.preventDefault();
              const follow = cursor.following && !snap;
              void apply("store", "", {
                name,
                slot: slot === "" ? null : Number(slot),
                // When following a playing deck the engine has a fresher position.
                ...(follow ? {} : { at }),
              });
            }}
          >
            <input
              aria-label="Cue name"
              placeholder="Cue name (optional)"
              maxLength={128}
              value={name}
              onChange={(e) => enter(e.target.value)}
            />
            <select
              aria-label="Save as"
              value={slot}
              onChange={(e) => pick(e.target.value)}
            >
              <option value="">Memory cue</option>
              {Array.from({ length: 16 }, (_, n) => (
                <option
                  key={n}
                  value={n}
                  disabled={mine.some((p) => p.slot === n)}
                >
                  Pad {n + 1}
                  {source.some((p) => p.slot === n) ? " · linked" : ""}
                </option>
              ))}
            </select>
            <button className="primary" data-id="store-cue" disabled={pending}>
              <Icon name="plus" />
              Save here
            </button>
          </form>
        )}
        {error && (
          <div role="alert" className="bad">
            {error}
          </div>
        )}
        <div className="cueTabs" role="group" aria-label="Cue list">
          <button
            type="button"
            className="bare"
            aria-pressed={tab === "saved"}
            onClick={() => switchList("saved")}
          >
            Saved cues
          </button>
          {suggestions.length > 0 && (
            <button
              type="button"
              className="bare"
              data-id="auto-cues"
              aria-pressed={tab === "auto"}
              onClick={() => switchList("auto")}
            >
              <span className="autoDiamond" aria-hidden="true" />
              Auto cues
            </button>
          )}
          <button
            type="button"
            className="bare"
            aria-pressed={editing}
            onClick={() => switchList("anatomy")}
          >
            Anatomy
          </button>
        </div>
        {editing &&
        (d.has_grid === false ||
          song.has_grid === false ||
          !(d.marks.bpm > 0)) ? (
          <div className="editorEmpty">
            Set a beatgrid before marking phrases.
          </div>
        ) : editing ? (
          <AnatomyEditor
            key={song.id}
            id={song.id}
            deck={d}
            rows={rows}
            edits={edits}
            move={cursor.move}
            at={at}
          />
        ) : tab === "auto" && suggestions.length ? (
          <Suggestions
            side={i}
            snapshot={snapshot}
            points={suggestions}
            bpm={
              !song.onGrid && song.analysis ? song.analysis.bpm : d.marks.bpm
            }
            onGrid={!!song.onGrid}
            at={cursor.at}
            move={(at) => cursor.move(at)}
            saved={cues
              .filter(
                ({ c, imported }) =>
                  c.slot == null &&
                  c.end == null &&
                  !(imported && hidden.includes(c.key)),
              )
              .map(({ c }) => c.at)}
            busy={pending}
            save={(at, name) =>
              void apply("store", "", { at, name, slot: null })
            }
          />
        ) : (
          <div className="editorEntries" key="saved">
            {!cues.length && (
              <div className="editorEmpty">
                Pick a spot above to save your first cue.
              </div>
            )}
            {cues.map(({ c, imported }) => {
              const muted = imported && hidden.includes(c.key);
              const covered =
                imported &&
                c.slot != null &&
                mine.some((p) => p.slot === c.slot);
              const unavailable = c.at >= d.length || Number(c.end) > d.length;
              const isHot = c.slot != null;
              const kind = isHot
                ? "Pad " + (c.slot! + 1)
                : c.end != null
                  ? "Loop"
                  : "Memory";
              const label =
                c.name ||
                (isHot
                  ? "Hot cue " + (c.slot! + 1)
                  : c.end != null
                    ? "Loop"
                    : "Memory cue");
              const renaming =
                change && "rename" in change && change.rename === c.key;
              const confirming =
                change && "remove" in change && change.remove === c.key;
              const info = [
                kind,
                c.end != null && "to " + clock(c.end, true),
                imported && (c.origin ?? "Rekordbox"),
                muted ? "hidden" : covered && "local cue on pad",
                unavailable && "outside track",
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <div
                  key={c.key}
                  data-cue={c.key}
                  className={
                    "cueEntry editorEntry" + (muted ? " mutedCue" : "")
                  }
                  data-active={Math.abs(c.at - cursor.at) < 1}
                  data-type={isHot ? "hot" : "memory"}
                >
                  <CueStyle
                    label={label}
                    id={c.key}
                    value={song.mine?.styles?.[c.key]}
                    hot={isHot}
                    loop={c.end != null}
                    busy={pending}
                    apply={(style) => apply("style", c.key, { style })}
                  />
                  <button
                    type="button"
                    className="bare editorShow"
                    disabled={unavailable}
                    data-id={"show-" + c.key}
                    onClick={() => cursor.move(c.at)}
                  >
                    <time>{clock(c.at, true)}</time>
                  </button>
                  {renaming ? (
                    <form
                      className="editorRename"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void apply("rename", c.key, { name: change.text });
                      }}
                    >
                      <input
                        aria-label="Rename cue"
                        maxLength={128}
                        autoFocus
                        value={change.text}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            edit(undefined);
                          }
                        }}
                        onChange={(e) =>
                          edit({ rename: c.key, text: e.target.value })
                        }
                      />
                      <button disabled={pending}>Save</button>
                      <button type="button" onClick={() => edit(undefined)}>
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="bare editorName"
                        disabled={unavailable}
                        onClick={() => cursor.move(c.at)}
                      >
                        <strong>{label}</strong>
                        <small>{info}</small>
                      </button>
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            className="bad"
                            disabled={pending}
                            onClick={() => apply("remove", c.key)}
                          >
                            Remove cue
                          </button>
                          <button type="button" onClick={() => edit(undefined)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          {imported ? (
                            <button
                              type="button"
                              className="bare"
                              data-id={"visibility-" + c.key}
                              data-hint="Only in this library"
                              disabled={pending}
                              onClick={() =>
                                apply(muted ? "restore" : "hide", c.key)
                              }
                            >
                              {muted ? "Restore" : "Hide"}
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="bare"
                                disabled={pending}
                                onClick={() =>
                                  edit({ rename: c.key, text: c.name })
                                }
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                className="bare"
                                aria-label={"Remove " + label}
                                disabled={pending}
                                onClick={() => edit({ remove: c.key })}
                              >
                                <Icon name="close" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            data-id={"go-" + c.key}
                            data-hint={"Moves deck " + (i + 1) + " to " + label}
                            disabled={unavailable || muted || pending}
                            onClick={() => apply("go", c.key)}
                          >
                            Go <Icon name="jump" size={14} />
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {Number(song.source?.tempos.length) > 1 && (
              <small>
                This track has {song.source?.tempos.length} tempo markers. The
                grid uses the first tempo.
              </small>
            )}
          </div>
        )}
      </div>
    </EditorWindow>
  );
}
