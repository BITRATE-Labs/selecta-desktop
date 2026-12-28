import { useId, useRef, useState } from "react";
import type { LayoutEdit } from "./visual-layout-store";
import type { SavedLayout, VisualScene } from "./visual-show";
import type { VisualDesk } from "./visuals-control";
import { Pop } from "./widgets";

type Operation = LayoutEdit["operation"];
type Prompt = {
  operation: Operation;
  revision: number;
  draft: VisualScene;
  target?: SavedLayout;
};

const labels = {
  create: "Create",
  rename: "Rename",
  update: "Update",
  delete: "Delete",
};

function request(
  { operation, target, draft }: Prompt,
  name: string,
): LayoutEdit {
  if (operation === "create") return { operation, name, layout: draft };
  if (!target) throw Error("Choose a saved layout.");
  const { id } = target;
  if (operation === "rename") return { operation, id, name };
  if (operation === "update") return { operation, id, layout: draft };
  return { operation, id };
}

function staleLayout(desk: VisualDesk, { revision, operation, draft }: Prompt) {
  if (revision !== desk.library.layoutRevision) return true;
  const replacing = operation === "create" || operation === "update";
  return replacing && draft !== desk.draft;
}

function EditLayout({
  desk,
  prompt,
  cancel,
  done,
}: {
  desk: VisualDesk;
  prompt: Prompt;
  cancel: () => void;
  done: () => void;
}) {
  const { operation, revision, target } = prompt;
  const details = useId();
  const naming = operation === "create" || operation === "rename";
  const [name, setName] = useState(operation === "rename" ? target!.name : "");
  const [error, warn] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = staleLayout(desk, prompt);
  async function submit() {
    if (busy || changed) return;
    setBusy(true);
    try {
      await desk.library.changeLayout(request(prompt, name), revision);
      done();
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <div
      className="vlLayoutPrompt"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (busy && e.key === "Escape") e.preventDefault();
      }}
    >
      <Pop
        title={labels[operation] + " layout" + (naming ? "" : "?")}
        close={() => {
          if (!busy) cancel();
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {naming ? (
            <label>
              Layout name
              <input
                ref={(node) => {
                  if (node) node.autofocus = true;
                }}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  warn("");
                }}
                required
              />
            </label>
          ) : (
            <p id={details}>
              {operation === "delete"
                ? `Delete “${target!.name}”? Your draft, media and live output will stay as they are.`
                : `Replace “${target!.name}” with the current Preview?`}
            </p>
          )}
          {changed ? (
            <p role="alert">
              Layouts changed. Cancel and review the latest version.
            </p>
          ) : (
            error && <p role="alert">{error}</p>
          )}
          <div className="line">
            <button
              type="button"
              ref={(node) => {
                if (node) node.autofocus = !naming;
              }}
              onClick={cancel}
              aria-describedby={naming ? undefined : details}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              type="submit"
              aria-describedby={naming ? undefined : details}
              className={operation === "delete" ? "vlDelete" : "primary"}
              disabled={busy || changed || (naming && !name.trim())}
            >
              {labels[operation]}
            </button>
          </div>
        </form>
      </Pop>
    </div>
  );
}

export function LayoutLibrary({ desk }: { desk: VisualDesk }) {
  const {
    layoutError,
    named,
    chosenLayout,
    chooseLayout,
    recall,
    layoutRevision,
  } = desk.library;
  const [prompt, ask] = useState<Prompt>();
  const [notice, tell] = useState("");
  const create = useRef<HTMLButtonElement>(null);
  function open(operation: Operation) {
    tell("");
    ask({
      operation,
      revision: layoutRevision,
      target: chosenLayout,
      draft: desk.draft,
    });
  }
  function done() {
    tell(prompt!.operation === "delete" ? "Layout deleted." : "Layout saved.");
    if (prompt!.operation === "delete")
      requestAnimationFrame(() => create.current?.focus());
    ask(undefined);
  }
  return (
    <div className="vlLibrary" role="group" aria-label="Saved layouts">
      <h3>Saved layouts</h3>
      {layoutError ? (
        <span role="alert">{layoutError}</span>
      ) : (
        <>
          {named.length > 0 && (
            <select
              aria-label="Saved layout"
              value={chosenLayout?.id ?? ""}
              onChange={(e) => {
                chooseLayout(e.target.value);
                tell("");
              }}
            >
              <option value="" disabled>
                Choose layout
              </option>
              {named.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {chosenLayout && (
            <button
              type="button"
              disabled={desk.pending}
              onClick={() => {
                tell("");
                recall(chosenLayout);
              }}
            >
              Load into Preview
            </button>
          )}
          <div className="vlLayoutActions">
            <button
              type="button"
              ref={create}
              data-hint="Save Preview as a new layout"
              onClick={() => open("create")}
            >
              Create…
            </button>
            {chosenLayout &&
              (["update", "rename", "delete"] as const).map((operation) => (
                <button
                  type="button"
                  key={operation}
                  onClick={() => open(operation)}
                >
                  {labels[operation]}…
                </button>
              ))}
          </div>
          {notice && <small role="status">{notice}</small>}
        </>
      )}
      {prompt && (
        <EditLayout
          desk={desk}
          prompt={prompt}
          cancel={() => ask(undefined)}
          done={done}
        />
      )}
    </div>
  );
}
