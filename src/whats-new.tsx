import { memo, useEffect, useMemo, useState } from "react";
import { version } from "../package.json";
import { complain } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import { desktopSetup } from "./first-run";
import { pendingFeatureTitle } from "./feature-steps";
import {
  canUndoSettingsChange,
  chooseMasterSettings,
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

// Closing the notes leaves the choice available in Help without reopening
// the dialog at every launch. Only a button press changes the profile.
function MasterChoice({ quiet }: { quiet: boolean }) {
  const { done } = useSettingsHistory();
  const [answer, setAnswer] = useState<"keep" | "use">();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(action: "keep" | "use") {
    setSaving(true);
    setFailed(false);
    try {
      await chooseMasterSettings(action);
      setAnswer(action);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  if (answer)
    return (
      <div role="status" className="noteMaster">
        {answer === "keep"
          ? "You kept your Master settings."
          : "Master now uses three bands and upward compression."}
      </div>
    );
  if (!done || done.includes("master-dynamics-v1")) return null;
  return (
    <section className="noteMaster" data-id="notes-master">
      <h3>Master dynamics</h3>
      <p>
        New profiles process bass, mids and highs separately. Upward compression
        can bring quiet passages up by 1 dB. Your settings stay as they are
        unless you choose the new defaults.
      </p>
      <details>
        <summary>What changes</summary>
        <p>
          Three bands and upward compression turn on. Upward compression and
          Auto gain share a 1 dB boost limit. The upward compressor uses a −36
          dBFS threshold, a 1.5∶1 ratio, 300 ms attack, 4 ms release and no
          makeup gain. Your EQ, downward compressor settings, limiter and
          headroom stay as you set them.
        </p>
      </details>
      <div>
        <button
          type="button"
          data-id="master-keep"
          disabled={saving}
          onClick={() => void choose("keep")}
        >
          Keep my settings
        </button>
        <button
          type="button"
          data-id="master-use"
          disabled={saving || !quiet}
          onClick={() => void choose("use")}
        >
          Use new defaults
        </button>
      </div>
      {!quiet && (
        <p role="status">
          Leave the room and stop playback, recording and streaming before
          changing Master settings.
        </p>
      )}
      {failed && (
        <p role="alert">
          Couldn’t save your choice. Try again when the decks are idle.
        </p>
      )}
    </section>
  );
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
  setup,
  quiet,
}: {
  close: () => void;
  setup: () => void;
  quiet: boolean;
}) {
  const history = useSettingsHistory();
  const [feature] = useState(() => desktopSetup && pendingFeatureTitle());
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
        <MasterChoice quiet={quiet} />
        {changed.length > 0 && (
          <details className="noteSettings" open={fresh.length > 0}>
            <summary>{labels.changed}</summary>
            {changed.map((row) => (
              <SettingChange key={row.id} row={row} />
            ))}
          </details>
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
      {feature && (
        <div className="noteSetup">
          <button
            type="button"
            className="bare"
            data-id="notes-setup"
            onClick={setup}
          >
            {feature}…
          </button>
        </div>
      )}
    </Pop>
  );
});
