import { memo, useEffect, useMemo, useState } from "react";
import { version } from "../package.json";
import { complain } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { desktopSetup } from "./first-run";
import {
  canUndoSettingsChange,
  markNotesShown,
  undoSettingsChange,
  useSettingsHistory,
  type History,
} from "./settings-store";
import { changeText, noteVersions, unseenNotes } from "./note-rules";
import labels from "./notes/labels.json";
import changes from "./settings-changes.json" with { type: "json" };
import registry from "./settings-registry.json" with { type: "json" };
import "./whats-new.css";

// Vite turns each local Markdown page and its pictures into one HTML string.
// No download or Markdown parser in the mixer.
const pages = import.meta.glob<string>("./notes/*.md", {
  query: "?selecta-note",
  import: "default",
  eager: true,
});
const versions = noteVersions(
  Object.keys(pages).map((file) => file.slice("./notes/".length, -3)),
  version,
);
const rows = changeText(
  changes.filter((c) => desktopSetup || !c.key.startsWith("midi.")),
  registry,
  labels,
);
function missed({ shown, told }: History) {
  const releases = new Set(versions);
  for (const { id } of told)
    if (rows.some((row) => row.id === id)) releases.add(id.split("-")[0]);
  return unseenNotes(noteVersions([...releases], version), shown);
}

export function useUnseenNotes() {
  const history = useSettingsHistory();
  return useMemo(() => missed(history).length > 0, [history]);
}

function SettingChange({ row }: { row: (typeof rows)[number] }) {
  const [saving, save] = useState(false);
  const [undone, restored] = useState(false);
  async function undo() {
    save(true);
    try {
      await undoSettingsChange(row.id);
      restored(true);
    } catch (error) {
      complain(error);
    } finally {
      save(false);
    }
  }
  return (
    <div className="noteChange">
      <span>{row.label}</span>
      <span role="status">
        {undone ? (
          <b>{row.before}</b>
        ) : (
          <>
            {row.before} <Icon name="arrow" size={14} /> <b>{row.after}</b>
          </>
        )}
      </span>
      {!undone && canUndoSettingsChange(row.id) && (
        <button
          type="button"
          aria-label={labels.undo + " " + row.label}
          disabled={saving}
          onClick={() => void undo()}
        >
          {labels.undo}
        </button>
      )}
    </div>
  );
}

export const WhatsNew = memo(function WhatsNew({
  close,
}: {
  close: () => void;
}) {
  const history = useSettingsHistory();
  // Keep every skipped version open even after the acknowledgement is saved.
  const [fresh] = useState(() => missed(history));
  useEffect(() => {
    if (fresh.length) void markNotesShown().catch(complain);
  }, [fresh]);
  const changed = rows.filter(
    (row) =>
      history.told.some((t) => t.id === row.id) &&
      (!fresh.length || fresh.includes(row.id.split("-")[0])),
  );
  return (
    <Pop title={labels.title} close={close} closeId="notes-close">
      <div className="updateNotes" data-id="update-notes" tabIndex={0}>
        {changed.length > 0 && (
          <section className="noteSettings">
            <h3>{labels.changed}</h3>
            {changed.map((row) => (
              <SettingChange key={row.id} row={row} />
            ))}
          </section>
        )}
        {versions.map((v, i) => {
          const content = (
            <div
              className="noteText"
              dangerouslySetInnerHTML={{
                __html: pages["./notes/" + v + ".md"],
              }}
            />
          );
          return (fresh.length ? fresh.includes(v) : i === 0) ? (
            <section className="noteVersion" key={v}>
              <h3>{v}</h3>
              {content}
            </section>
          ) : (
            <details key={v}>
              <summary>{v}</summary>
              {content}
            </details>
          );
        })}
      </div>
    </Pop>
  );
});
