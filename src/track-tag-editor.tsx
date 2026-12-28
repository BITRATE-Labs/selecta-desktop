import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { send, songMap, type Song, type Library } from "./api";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { tagKey } from "./local-tags";
import {
  addDrumAndBass,
  emptyTags,
  groupTags,
  styleKey,
  swatches,
  starterStyles,
  tagChanges,
  taggable,
  tagTargets,
  validParents,
  withoutTag,
  type TrackTag,
  type Membership,
} from "./track-tags";
import "./track-tag-editor.css";

export const OpenTrackTags = createContext<((rows: Song[]) => void) | null>(
  null,
);

export function PersonalTags({
  lib,
  refresh,
  review,
  children,
}: {
  lib: Library;
  refresh: () => Promise<unknown>;
  review: boolean;
  children: ReactNode;
}) {
  const [editing, edit] = useState<{ rows: Song[]; lib: Library }>();
  const open = useMemo(
    () =>
      review
        ? null
        : (rows: Song[]) => {
            const items = songMap(lib.songs);
            const unique = new Map<string, Song>();
            for (const row of rows) {
              const current = items.get(row.id) ?? row;
              if (taggable(current)) unique.set(tagKey(current), current);
            }
            if (rows.length && !unique.size) return;
            edit({ rows: [...unique.values()], lib });
          },
    [lib, review],
  );
  return (
    <OpenTrackTags.Provider value={open}>
      {children}
      {editing && (
        <TagEditor
          {...editing}
          close={() => edit(undefined)}
          refresh={refresh}
        />
      )}
    </OpenTrackTags.Provider>
  );
}

export function TagChips({
  tags,
  limit = 2,
}: {
  tags: TrackTag[];
  limit?: number;
}) {
  return (
    <span className="tagChips" data-hint={tags.map((t) => t.name).join(" · ")}>
      {tags.slice(0, limit).map((t) => (
        <span
          key={t.id}
          style={{ color: `color-mix(in srgb,${t.color} 69%, white)` }}
        >
          <i style={{ backgroundColor: t.color }} />
          {t.name}
        </span>
      ))}
      {tags.length > limit && <small>+{tags.length - limit}</small>}
    </span>
  );
}

export function TrackTagsButton({ song }: { song: Song }) {
  const open = useContext(OpenTrackTags);
  if (!open || !taggable(song)) return null;
  return (
    <button
      type="button"
      className="trackTagsButton"
      data-id="edit-track-tags"
      onClick={() => open([song])}
    >
      <Icon name="tag" size={14} />
      Tags
      {song.tags?.length ? (
        <TagChips tags={song.tags} />
      ) : (
        <Icon name="plus" size={14} />
      )}
    </button>
  );
}

const fresh = (i = 0): TrackTag => ({
  id: "",
  name: "",
  color: swatches[i % swatches.length],
});

function TagEditor({
  lib,
  rows,
  close,
  refresh,
}: {
  lib: Library;
  rows: Song[];
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const state = lib.catalog?.track_tags ?? emptyTags;
  const selected = rows.length > 0;
  const [labels, setLabels] = useState(state.definitions);
  const [draft, write] = useState(() => fresh(labels.length));
  const [choices, choose] = useState<Membership>({});
  const [search, filter] = useState("");
  const [removing, remove] = useState(false);
  const [saving, busy] = useState(false);
  const [error, fail] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const groups = useMemo(() => groupTags(labels), [labels]);
  const parents = useMemo(
    () => new Set(validParents(labels, draft.id).map((t) => t.id)),
    [labels, draft.id],
  );
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const row of rows)
      for (const t of row.tags ?? [])
        result.set(t.id, (result.get(t.id) ?? 0) + 1);
    return result;
  }, [rows]);
  const uses = useMemo(() => {
    const result = new Map<string, number>();
    for (const ids of Object.values(state.assigned))
      for (const id of ids) result.set(id, (result.get(id) ?? 0) + 1);
    return result;
  }, [state]);
  const name = draft.name.trim();
  const conflict =
    !!name &&
    labels.some(
      (t) => t.id !== draft.id && styleKey(t.name) === styleKey(name),
    );
  const editing = !!draft.id;
  const original = labels.find((t) => t.id === draft.id);
  const pending = editing
    ? !original ||
      original.name !== name ||
      original.color !== draft.color ||
      original.parent !== draft.parent
    : !!name;
  const dirty =
    labels !== state.definitions || Object.keys(choices).length > 0 || pending;
  const invalid = conflict || (editing && !name);
  const subtitle =
    rows.length === 1
      ? [rows[0].artist, rows[0].title].filter(Boolean).join(" · ")
      : selected
        ? rows.length + " tracks selected"
        : "Personal library";
  const prepare = () => {
    if (!pending) return { definitions: labels, changes: choices };
    const tag = { ...draft, name, id: draft.id || crypto.randomUUID() };
    const definitions = editing
      ? labels.map((t) => (t.id === draft.id ? tag : t))
      : [...labels, tag];
    const changes =
      selected && !editing ? { ...choices, [tag.id]: true } : choices;
    return { definitions, changes };
  };
  function begin(tag?: TrackTag) {
    if (invalid) {
      input.current?.focus();
      return;
    }
    const { definitions, changes } = prepare();
    setLabels(definitions);
    choose(changes);
    write(
      tag
        ? (definitions.find((t) => t.id === tag.id) ?? tag)
        : fresh(definitions.length),
    );
    remove(false);
    fail("");
    input.current?.focus();
  }
  function drop() {
    const next = withoutTag(labels, draft.id);
    setLabels(next);
    write(fresh(next.length));
    remove(false);
  }
  async function save() {
    if (saving || invalid || removing) return;
    if (!dirty) {
      close();
      return;
    }
    const { definitions, changes } = prepare();
    busy(true);
    fail("");
    try {
      const membership = tagChanges(rows, definitions, changes);
      const targets =
        membership.add.length || membership.remove.length
          ? tagTargets(rows, lib)
          : [];
      await send("track_tags", {
        revision: state.revision,
        definitions,
        tracks: targets,
        ...membership,
      });
      await refresh();
      close();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      busy(false);
    }
  }
  const query = search.trim().toLowerCase();
  const filtered = groups.filter(({ path }) =>
    path.toLowerCase().includes(query),
  );
  const canSeed = starterStyles.some(
    (name) => !labels.some((t) => styleKey(t.name) === styleKey(name)),
  );
  return (
    <Pop
      title={selected ? "Tag tracks" : "Manage tags"}
      dismissal={saving ? "locked" : dirty ? "explicit" : "any"}
      close={close}
    >
      <div className="personalTags" data-id="personal-tags">
        <p className="tagSelection">{subtitle}</p>
        <div className="tagColumns">
          <section className="tagPicker">
            <div className="tagFind">
              <input
                type="search"
                placeholder="Find a tag"
                aria-label="Find a tag"
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
              <button
                type="button"
                data-id="new-tag"
                onClick={() => begin()}
                disabled={invalid}
              >
                <Icon name="plus" size={14} />
                New
              </button>
            </div>
            <div className="tagRows">
              {!filtered.length && (
                <div className="tagEmpty">
                  <Icon name="tag" size={24} />
                  <strong>
                    {query ? "No matching tags" : "Organize tracks your way"}
                  </strong>
                  {!query && (
                    <span>
                      Tag genres, moods or moments in a set. A track can have
                      several tags.
                    </span>
                  )}
                </div>
              )}
              {filtered.map(({ tag, depth, path }) => {
                const count = counts.get(tag.id) ?? 0;
                const checked =
                  choices[tag.id] ??
                  (count === 0
                    ? false
                    : count === rows.length
                      ? true
                      : "mixed");
                const start = () => begin(tag);
                return (
                  <div
                    key={tag.id}
                    className="tagOption"
                    data-editing={draft.id === tag.id || undefined}
                  >
                    <button
                      type="button"
                      role={selected ? "checkbox" : undefined}
                      aria-label={tag.name}
                      aria-checked={selected ? checked : undefined}
                      data-hint={path}
                      style={{ paddingLeft: 9 + Math.min(depth, 5) * 14 }}
                      onClick={() =>
                        selected
                          ? choose({
                              ...choices,
                              [tag.id]:
                                count > 0 &&
                                count < rows.length &&
                                checked === false
                                  ? undefined
                                  : checked !== true,
                            })
                          : start()
                      }
                    >
                      {selected && (
                        <b aria-hidden>
                          {checked === "mixed" ? "−" : checked ? "✓" : ""}
                        </b>
                      )}
                      <i style={{ background: tag.color }} />
                      <span>{tag.name}</span>
                      <small>
                        {selected
                          ? checked === "mixed"
                            ? count + "/" + rows.length
                            : ""
                          : (uses.get(tag.id) ?? 0)}
                      </small>
                    </button>
                    <button
                      type="button"
                      className="bare"
                      aria-label={"Edit " + tag.name}
                      onClick={start}
                    >
                      <Icon name="settings" size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
            {canSeed && (
              <button
                type="button"
                data-id="dnb-tags"
                className="bare starterTags"
                onClick={() => {
                  setLabels(addDrumAndBass(labels));
                  filter("");
                }}
              >
                Add DnB starter tags
              </button>
            )}
          </section>
          <form
            className="tagForm"
            onSubmit={(e) => {
              e.preventDefault();
              if (name && !invalid) {
                begin();
                filter("");
              }
            }}
          >
            <strong>{editing ? "Edit tag" : "New tag"}</strong>
            <label>
              Name
              <input
                ref={input}
                maxLength={64}
                value={draft.name}
                onChange={(e) => write({ ...draft, name: e.target.value })}
                aria-label="Tag name"
                placeholder="e.g. Jungle"
              />
            </label>
            <div className="tagSwatches">
              {swatches.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-pressed={color === draft.color}
                  aria-label={"Tag color " + color}
                  style={{ backgroundColor: color }}
                  onClick={() => write({ ...draft, color })}
                >
                  {draft.color === color && <Icon name="check" size={13} />}
                </button>
              ))}
              <input
                type="color"
                value={draft.color}
                aria-label="Custom tag color"
                onChange={(e) => write({ ...draft, color: e.target.value })}
              />
            </div>
            <label>
              Parent tag
              <select
                aria-label="Parent tag"
                value={draft.parent ?? ""}
                onChange={(e) =>
                  write({ ...draft, parent: e.target.value || undefined })
                }
              >
                <option value="">No parent</option>
                {groups
                  .filter((g) => parents.has(g.tag.id))
                  .map(({ tag, path }) => (
                    <option key={tag.id} value={tag.id}>
                      {path}
                    </option>
                  ))}
              </select>
            </label>
            <small>
              {draft.parent
                ? "Filtering by the parent also finds this tag."
                : "Use a parent to group related tags."}
            </small>
            {conflict && <p role="alert">That tag already exists.</p>}
            {!removing && (
              <div className="tagFormButtons">
                <button
                  type="submit"
                  disabled={!name || invalid}
                  data-id="stage-tag"
                >
                  {editing
                    ? "Update tag"
                    : selected
                      ? "Add and select"
                      : "Add tag"}
                </button>
                {editing && (
                  <button
                    type="button"
                    className="bare danger"
                    onClick={() => remove(true)}
                  >
                    Delete…
                  </button>
                )}
              </div>
            )}
            {removing && (
              <>
                <small>
                  Remove this tag from {uses.get(draft.id) ?? 0} tracks? Child
                  tags move up one level.
                </small>
                <div className="tagFormButtons">
                  <button type="button" onClick={() => remove(false)}>
                    Keep
                  </button>
                  <button
                    type="button"
                    className="danger"
                    data-id="delete-tag"
                    onClick={drop}
                  >
                    Remove tag
                  </button>
                </div>
              </>
            )}
          </form>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="tagBottom">
          <small>
            {selected
              ? "A dash means some selected tracks have this tag."
              : "Tag colors and groups stay in your library."}
          </small>
          <button
            type="button"
            className="bare"
            onClick={close}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            data-id="save-tags"
            onClick={() => void save()}
            disabled={saving || invalid || removing}
          >
            {saving ? "Saving…" : dirty ? "Save tags" : "Done"}
          </button>
        </div>
      </div>
    </Pop>
  );
}
