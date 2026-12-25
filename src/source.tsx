import { useState } from "react";
import { send, complain, type Library } from "./api";
import { keptNote } from "./explorer";
import { type Progress } from "./music";
import { Pop } from "./widgets";
import { Icon } from "./icons";

type Report = {
  items: number;
  lists: number;
  missing: number;
  skipped: number;
};
function counts(r: Report) {
  return [
    r.items.toLocaleString() + " tracks",
    r.lists.toLocaleString() + " playlists",
    r.missing ? r.missing.toLocaleString() + " unavailable" : "",
    r.skipped
      ? r.skipped.toLocaleString() + " missing playlist references"
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
type SourceAction =
  | "refresh"
  | "detected"
  | "choose"
  | "database"
  | "native"
  | "pause"
  | "resume"
  | "connect";
export async function readSource(method: SourceAction, index?: number) {
  const value = await send<Report | null>("xml", { method, index });
  if (value && method !== "connect")
    complain("Updated collection · " + counts(value));
}
export function SourceSetup({
  lib,
  progress,
  close,
}: {
  lib: Library;
  progress: Progress;
  close: () => void;
}) {
  const [error, warn] = useState(""),
    [pending, wait] = useState(false),
    [change, replace] = useState(false);
  const linked = lib.catalog?.linked,
    found = lib.discovery?.files ?? [],
    db = lib.discovery?.database;
  const pause = lib.catalog?.source_paused;
  const rows = lib.native?.records ?? Object.keys(linked?.items ?? {}).length;
  const ready = linked && (!linked.native || lib.native);
  const busy = pending || progress.active;
  function start(method: SourceAction, index?: number) {
    wait(true);
    warn("");
    readSource(method, index)
      .then(async () => {
        replace(false);
        if (method === "resume" && linked?.native) await readSource("connect");
      })
      .catch((e) => warn(String(e)))
      .finally(() => wait(false));
  }
  return (
    <Pop title="Rekordbox" close={close}>
      <div className="xmlSetup">
        <section className="sourceStatus">
          <div className="sourceTitle">
            <Icon name={ready ? "link" : "folder"} size={20} />
            <div>
              <strong>
                {linked?.native
                  ? "Local collection"
                  : linked
                    ? "XML collection"
                    : progress.active
                      ? "Reading collection…"
                      : db
                        ? "Local library found"
                        : "Choose your collection"}
              </strong>
              {ready && (
                <p data-id="xml-count">
                  {counts({
                    items: rows,
                    lists: lib.native?.lists ?? linked.lists.length,
                    missing: linked.missing,
                    skipped: linked.skipped_refs,
                  })}
                </p>
              )}
            </div>
            {linked && (
              <button
                disabled={busy}
                data-id="refresh-xml"
                onClick={() => start("refresh")}
              >
                <Icon name="reset" /> Refresh
              </button>
            )}
          </div>
          {linked && <p className="sourcePath">{linked.file}</p>}
          {linked && (
            <label className="followSource">
              <input
                type="checkbox"
                data-id="follow-source"
                checked={!pause}
                disabled={busy}
                onChange={(e) => start(e.target.checked ? "resume" : "pause")}
              />
              {linked.native
                ? "Check for changes between mixes"
                : "Check for a newer export on startup"}
            </label>
          )}
          {!linked && !progress.active && (
            <p>
              {db
                ? "Use the music, playlists and cues already on this computer."
                : "Open a local library or a collection exported as XML. You can also add music folders from the Library menu."}
            </p>
          )}
          {ready && !!lib.native?.smart && (
            <p>Smart playlists show saved entries only.</p>
          )}
          {progress.active && !progress.folder && (
            <div className="line" role="status">
              <progress
                max={progress.total || 1}
                value={progress.total ? progress.completed : undefined}
              />
              <span>
                {progress.total
                  ? progress.completed.toLocaleString() +
                    " / " +
                    progress.total.toLocaleString()
                  : "Reading library…"}
              </span>
              <button
                disabled={progress.cancel}
                onClick={() => send("cancel_xml").catch(complain)}
              >
                Cancel
              </button>
            </div>
          )}
        </section>
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        {linked && (
          <button
            data-id="source-change"
            className="bare"
            aria-expanded={change}
            disabled={busy}
            onClick={() => replace(!change)}
          >
            {change ? "Keep current source" : "Choose a different source…"}
          </button>
        )}
        {(!linked || change) && (
          <div className="sourceChoices">
            {linked && (
              <p>
                Switching replaces the Rekordbox playlists and imported cues.
                Your own playlists and cues stay here.
              </p>
            )}
            {db && (
              <button
                data-id="use-native"
                className="primary"
                disabled={busy}
                onClick={() => start("native")}
              >
                <Icon name="library" /> Use installed library
              </button>
            )}
            {found.map(
              (path, i) =>
                path !== linked?.file && (
                  <button
                    key={path}
                    className="sourcePath"
                    data-id={"found-xml-" + i}
                    disabled={busy}
                    onClick={() => start("detected", i)}
                  >
                    <Icon name="link" />
                    {path}
                  </button>
                ),
            )}
            <div className="line">
              <button
                data-id="choose-db"
                disabled={busy}
                onClick={() => start("database")}
              >
                <Icon name="folder" /> Choose database…
              </button>
              <button
                data-id="choose-xml"
                disabled={busy}
                onClick={() => start("choose")}
              >
                <Icon name="folder" /> Choose XML file…
              </button>
            </div>
          </div>
        )}
        <p>
          Rekordbox stays read-only. Your cues take priority on shared pads. Use
          the deck’s flag to hide or restore imported cues.
        </p>
      </div>
    </Pop>
  );
}
type ImportReport = {
  count: number;
  new: number;
  lists: number;
  skipped: number;
  missing: number;
  errors: string[];
  kept?: number;
};
export async function readFolder(
  options: {
    nested?: boolean;
    lists?: boolean;
    private?: boolean;
    analyze?: boolean;
  } = {},
) {
  const r = await send<ImportReport | null>("import", {
    analyze: true,
    ...options,
  });
  if (r && !document.querySelector("dialog[open] .folderSetup"))
    complain(folderSummary(r));
  return r;
}
function folderSummary(r: ImportReport) {
  return [
    r.count.toLocaleString() + " checked",
    r.new.toLocaleString() + (r.new === 1 ? " new track" : " new tracks"),
    r.lists
      ? r.lists.toLocaleString() +
        (r.lists === 1 ? " new playlist" : " new playlists")
      : "",
    keptNote(r.kept),
    r.missing
      ? r.missing.toLocaleString() +
        (r.missing === 1 ? " unmatched entry" : " unmatched entries")
      : "",
    r.skipped + r.errors.length
      ? (r.skipped + r.errors.length).toLocaleString() + " skipped"
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function FolderSetup({
  progress,
  close,
}: {
  progress: Progress;
  close: () => void;
}) {
  const [nested, recurse] = useState(true);
  const [lists, copy] = useState(true);
  const [locked, protect] = useState(false);
  const [analyze, prepare] = useState(true);
  const [result, report] = useState<ImportReport | null>(null);
  const [pending, wait] = useState(false);
  const [error, warn] = useState("");
  const busy = pending || progress.active;
  async function start() {
    wait(true);
    warn("");
    report(null);
    try {
      report(await readFolder({ nested, lists, private: locked, analyze }));
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Pop title="Add folders & playlists" close={close}>
      <div className="xmlSetup folderSetup">
        <p>
          Files stay in place. Large folders may take a few minutes to check.
        </p>
        <fieldset disabled={busy}>
          <label className="check">
            <input
              type="checkbox"
              data-id="include-folders"
              checked={nested}
              onChange={(e) => recurse(e.target.checked)}
            />
            Include subfolders
          </label>
          <label className="check">
            <input
              type="checkbox"
              data-id="include-lists"
              checked={lists}
              onChange={(e) => copy(e.target.checked)}
            />
            Copy M3U and M3U8 playlists
          </label>
          {lists && (
            <p>
              Only tracks in the selected folders are included. If a list
              changes, it gets a new copy.
            </p>
          )}
          <label className="check">
            <input
              type="checkbox"
              data-id="prepare-grids"
              checked={analyze}
              onChange={(e) => prepare(e.target.checked)}
            />
            Find missing keys and tempos while the decks are idle
          </label>
          <label className="check">
            <input
              type="checkbox"
              data-id="keep-private"
              checked={locked}
              onChange={(e) => protect(e.target.checked)}
            />
            Keep these tracks private
          </label>
          <p>
            {locked
              ? "Includes matching tracks already in your library. You'll be asked before sharing them. Music already sent stays in the room."
              : "In a room, previews can send audio while you browse. Private tracks stay private."}
          </p>
        </fieldset>
        <div className="line">
          {progress.active && progress.folder ? (
            <>
              <progress
                max={progress.total || 1}
                value={progress.total ? progress.completed : undefined}
              />
              <span>
                {progress.total
                  ? progress.completed.toLocaleString() +
                    " / " +
                    progress.total.toLocaleString()
                  : "Finding music…"}
              </span>
              <button
                disabled={
                  progress.cancel ||
                  (!!progress.total && progress.completed === progress.total)
                }
                onClick={() => send("cancel_import").catch(complain)}
              >
                Stop import
              </button>
            </>
          ) : (
            <button
              className="primary"
              data-id="start-folder"
              disabled={busy}
              onClick={start}
            >
              <Icon name="folder" />
              {locked ? "Choose private folder…" : "Choose folder…"}
            </button>
          )}
        </div>
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        {result && (
          <section data-id="folder-result" role="status">
            <strong>{folderSummary(result)}</strong>
            {result.errors.length > 0 && (
              <details>
                <summary>Files that could not be read</summary>
                {result.errors.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </details>
            )}
          </section>
        )}
      </div>
    </Pop>
  );
}
