import { useRef, useState, type DragEvent } from "react";
import { complain, offerUndo } from "./api";
import { here, type Point } from "./crate";
import { Flyout } from "./library-menus";
import { freeName, type LayoutEdit } from "./visual-layout-store";
import type { SavedLayout } from "./visual-show";
import { LayoutPicture } from "./visual-tiles";
import type { VisualDesk } from "./visuals-control";

const sceneDrag = "application/x-selecta-scene";

function SceneName({
  name,
  save,
  close,
}: {
  name: string;
  save: (name: string) => void;
  close: () => void;
}) {
  const [text, type] = useState(name);
  const cancelled = useRef(false);
  return (
    <input
      aria-label="Scene name"
      ref={(node) => {
        // Only when it opens, not on every letter.
        if (node && !node.dataset.open) {
          node.dataset.open = "1";
          node.select();
        }
      }}
      maxLength={64}
      value={text}
      onChange={(e) => type(e.target.value)}
      onBlur={() => {
        close();
        if (!cancelled.current && text.trim() && text.trim() !== name)
          save(text);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        cancelled.current = e.key === "Escape";
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
    />
  );
}

/** The scenes of this destination, in the DJ's order. A click loads one into
 * Preview. Nothing here changes what is on air. */
export function SceneList({ desk }: { desk: VisualDesk }) {
  const { named, chosenLayout, activeLayout, liveLayout, layoutError } =
    desk.library;
  const { chooseLayout, changeLayout, recall } = desk.library;
  const [naming, rename] = useState<string>();
  const [menu, openMenu] = useState<{ id: string; at: Point }>();
  const picked = named.find((item) => item.id === menu?.id);
  const names = named.map((item) => item.name);
  const edited = chosenLayout && activeLayout !== chosenLayout.id;

  const change = (edit: LayoutEdit, then: (id: string) => void = Object) =>
    void changeLayout(edit).then(then, complain);
  const add = () =>
    change(
      {
        operation: "create",
        name: freeName("Scene", names),
        layout: desk.draft,
      },
      (id) => {
        chooseLayout(id);
        rename(id);
      },
    );
  const duplicate = ({ name, layout }: SavedLayout, at: number) =>
    change(
      { operation: "create", name: freeName(name, names), layout, at },
      rename,
    );
  const update = ({ id, name, layout }: SavedLayout) =>
    change({ operation: "update", id, layout: desk.draft }, () =>
      offerUndo({
        text: "Updated " + name,
        undo: () => changeLayout({ operation: "update", id, layout }),
      }),
    );
  const remove = ({ id, name, layout }: SavedLayout, at: number) =>
    change({ operation: "delete", id }, () =>
      offerUndo({
        text: "Deleted " + name,
        undo: () => changeLayout({ operation: "create", name, layout, at }),
      }),
    );
  const move = (id: string, at: number) =>
    change({ operation: "move", id, at });

  function drop(e: DragEvent<HTMLElement>, over: number) {
    const from = named.findIndex(
      (item) => item.id === e.dataTransfer.getData(sceneDrag),
    );
    delete e.currentTarget.dataset.insert;
    if (from < 0) return;
    e.preventDefault();
    const at = over + (after(e) ? 1 : 0) - (from < over ? 1 : 0);
    const to = from === over ? from : at;
    if (to !== from) move(named[from].id, to);
  }

  if (layoutError) return <span role="alert">{layoutError}</span>;
  const run = (act: () => void) => () => {
    openMenu(undefined);
    act();
  };
  const place = named.findIndex((item) => item.id === picked?.id);
  return (
    <div className="vjScenes" role="group" aria-label="Scenes">
      <strong>Scenes</strong>
      {named.map((item, i) =>
        naming === item.id ? (
          <SceneName
            key={item.id}
            name={item.name}
            save={(name) => change({ operation: "rename", id: item.id, name })}
            close={() => rename(undefined)}
          />
        ) : (
          <button
            key={item.id}
            type="button"
            data-scene={item.id}
            aria-label={"Preview " + item.name}
            aria-pressed={item === chosenLayout}
            aria-keyshortcuts={(i < 9 ? `Shift+${i + 1} ` : "") + "F2 Delete"}
            disabled={desk.pending}
            data-hint={item.name + (i < 9 ? " · Shift+" + (i + 1) : "")}
            onClick={() => recall(item)}
            onContextMenu={(e) => openMenu({ id: item.id, at: here(e) })}
            onKeyDown={(e) => {
              if (e.key === "F2") rename(item.id);
              else if (e.key === "Delete") remove(item, i);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData(sceneDrag, item.id);
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(sceneDrag)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              e.currentTarget.dataset.insert = after(e) ? "after" : "before";
            }}
            onDragLeave={(e) => delete e.currentTarget.dataset.insert}
            onDrop={(e) => drop(e, i)}
          >
            <LayoutPicture
              layout={item.layout}
              base={desk.base}
              scene={desk.told.onScreen?.scene}
            />
            <span>{item.name}</span>
            {item.id === liveLayout && <em>Live</em>}
          </button>
        ),
      )}
      <button
        type="button"
        data-id="add-scene"
        aria-label="Add a scene"
        data-hint="Add a scene"
        onClick={add}
      >
        +
      </button>
      {edited && (
        <button
          type="button"
          data-id="update-scene"
          onClick={() => update(chosenLayout)}
        >
          Update {chosenLayout.name}
        </button>
      )}
      {menu && picked && (
        <Flyout
          at={menu.at}
          label={picked.name}
          close={() => openMenu(undefined)}
        >
          <div className="trackOptions">
            <strong>{picked.name}</strong>
            <button className="bare" onClick={run(() => rename(picked.id))}>
              Rename
            </button>
            <button
              className="bare"
              onClick={run(() => duplicate(picked, place + 1))}
            >
              Duplicate
            </button>
            <button
              className="bare"
              disabled={!place}
              onClick={run(() => move(picked.id, place - 1))}
            >
              Move left
            </button>
            <button
              className="bare"
              disabled={place === named.length - 1}
              onClick={run(() => move(picked.id, place + 1))}
            >
              Move right
            </button>
            <button className="bare" onClick={run(() => remove(picked, place))}>
              Delete
            </button>
          </div>
        </Flyout>
      )}
    </div>
  );
}

function after(e: DragEvent<HTMLElement>) {
  const { left, width } = e.currentTarget.getBoundingClientRect();
  return e.clientX > left + width / 2;
}
