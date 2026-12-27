import { useEffect, useRef, useState } from "react";
import { send } from "./api";
import { Icon } from "./icons";
import { exactId } from "./rekordbox";
import { readVault, type Folder, type Stored } from "./selecta-data";
import { readLibrary, shareable, sync } from "./selecta-sync";

/** Tracks someone asked to keep, as the library shows them. */
export type Keep = {
  name: string;
  ids: string[];
  /** Playlists that go to Selecta with their tracks. */
  lists?: string[];
};
export type Moves = {
  running: boolean;
  paused: boolean;
  transfers: {
    number: number;
    name: string;
    size: number;
    done: number;
    step: "waiting" | "working" | "done" | "failed" | "stopped";
    note: string;
    up: boolean;
  }[];
};
type Reason = "private" | "stored" | "missing" | "format" | "large";
type Review = {
  ready: { id: string; name: string; size: number }[];
  skipped: { id: string; name: string; reason: Reason }[];
};
type Run = (fn: (signal: AbortSignal) => Promise<void>) => void;

const why: Record<Reason, string> = {
  private: "Private, stays here",
  stored: "Already in your vault",
  missing: "No file on this computer",
  format: "Not a WAV, AIFF, FLAC or MP3 file",
  large: "Over 1 GB",
};
const total = (rows: { size: number }[]) =>
  rows.reduce((sum, r) => sum + r.size, 0);
export const size = (bytes: number) =>
  bytes >= 1024 ** 3
    ? (bytes / 1024 ** 3).toFixed(2) + " GB"
    : (bytes / 1024 ** 2).toFixed(1) + " MB";
const files = (n: number) => n + (n === 1 ? " file" : " files");

function reasonsFor(rows: Moves["transfers"]) {
  // One reason often holds for the whole queue. Say it once.
  const reasons = new Map<string, string[]>();
  for (const t of rows)
    if (t.note || t.step !== "done") {
      const note = t.note || "Stopped";
      reasons.set(note, [...(reasons.get(note) ?? []), t.name]);
    }
  return reasons;
}

function transferProgress(moves: Moves) {
  const rows = moves.transfers;
  const now = rows.find((t) => t.step === "working");
  const done = rows.filter((t) => t.step === "done");
  const left = rows.filter((t) => t.step === "failed" || t.step === "stopped");
  const reasons = reasonsFor(rows);
  const label = !moves.running
    ? done.length +
      " of " +
      files(rows.length) +
      (left.length ? " done" : rows[0].up ? " kept" : " saved")
    : moves.paused
      ? "Waiting until nothing is playing"
      : now?.note ||
        (now?.up === false ? "Getting " : "Keeping ") +
          Math.min(done.length + 1, rows.length) +
          " of " +
          rows.length +
          (now ? " · " + now.name : "");
  return { left, reasons, label };
}

/** Progress of the queue, whichever tab is open. */
export function Transfers({
  moves,
  act,
  syncing,
}: {
  moves: Moves;
  act: (request: object) => void;
  /** Sync has its own Stop. */
  syncing: boolean;
}) {
  const rows = moves.transfers;
  if (!rows.length) return null;
  const { left, reasons, label } = transferProgress(moves);
  const moved = rows.reduce(
    (sum, t) => sum + (t.step === "done" ? t.size : t.done),
    0,
  );
  return (
    <div className="selDownload selMoves" data-id="vault-transfers">
      <div className="selLine">
        <b role="status">{label}</b>
        <span className="grow" />
        {moves.running ? (
          <>
            <small>
              {size(moved)} of {size(total(rows))}
            </small>
            {!syncing && (
              <button data-id="vault-stop" onClick={() => act({ op: "stop" })}>
                Stop
              </button>
            )}
          </>
        ) : (
          left.length > 0 && (
            <button data-id="vault-retry" onClick={() => act({ op: "retry" })}>
              <Icon name="reset" size={14} />{" "}
              {left.every((t) => t.step === "stopped")
                ? "Continue"
                : "Try again"}
            </button>
          )
        )}
      </div>
      {moves.running && (
        <progress
          aria-label="Transfer progress"
          value={moved}
          max={total(rows) || 1}
        />
      )}
      {moves.running && (
        <small>
          {moves.paused
            ? "Transfers wait while a deck plays, a recording runs or you’re in a room. An interrupted upload starts that file again."
            : "You can close this window. Quitting Selecta ends the queue."}
        </small>
      )}
      {!moves.running && reasons.size > 0 && (
        <ul className="selHistory" tabIndex={0}>
          {[...reasons].map(([note, names]) => (
            <li key={note}>
              <span>{note}</span>
              <ul>
                {names.map((name, i) => (
                  <li key={i}>
                    <small>{name}</small>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function singlePrivate(keep: Keep, skipped: Review["skipped"]) {
  return !keep.lists &&
    keep.ids.length === 1 &&
    skipped[0]?.reason === "private"
    ? skipped[0]
    : undefined;
}
function VaultNotice() {
  return (
    <small>
      Files you keep are private, even if you share the folder. Sharing audio
      requires adding it to a Group on the website. Selecta holds the encryption
      keys, so its operator could open your files. Cues and grids you made here
      aren’t included.
    </small>
  );
}
function Skipped({ rows: skipped }: { rows: Review["skipped"] }) {
  return (
    <>
      {" "}
      {(Object.keys(why) as Reason[]).map((reason) => {
        const rows = skipped.filter((s) => s.reason === reason);
        if (!rows.length) return null;
        return (
          <details className="selChange" key={reason} data-skip={reason}>
            <summary>
              {why[reason]}: {rows.length}
            </summary>
            <ul tabIndex={0}>
              {rows.map((r) => (
                <li key={r.id}>{r.name || "Unavailable track"}</li>
              ))}
            </ul>
          </details>
        );
      })}
    </>
  );
}

function KeepReview({
  keep,
  run,
  busy,
  act,
  reload,
  close,
}: {
  keep: Keep;
  run: Run;
  busy: boolean;
  act: (request: object) => void;
  reload: () => void;
  close: () => void;
}) {
  const [review, show] = useState<Review>();
  const [progress, tell] = useState("");
  function check() {
    run(async (signal) => {
      const ids = new Set<string>();
      let gone = 0;
      for (const [i, id] of keep.ids.entries()) {
        if (keep.ids.length > 1) tell(i + 1 + " / " + keep.ids.length);
        // A Rekordbox row names a file that has to be found and read first.
        await exactId(id).then(
          (exact) => ids.add(exact),
          () => gone++,
        );
        signal.throwIfAborted();
      }
      const found = await send<Review>("selecta_vault", {
        op: "review",
        ids: [...ids].filter((id) => {
          const exact = /^[0-9a-f]{64}$/.test(id);
          if (!exact) gone++;
          return exact;
        }),
      });
      signal.throwIfAborted();
      for (let i = 0; i < gone; i++)
        found.skipped.push({ id: "gone-" + i, name: "", reason: "missing" });
      show(found);
    });
  }
  useEffect(() => {
    check();
    // One check for each request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!review)
    return (
      <div className="selEmpty">
        {busy ? (
          <b role="status">Checking your files… {progress}</b>
        ) : (
          <button data-id="vault-check" onClick={check}>
            <Icon name="reset" /> Try again
          </button>
        )}
      </div>
    );
  const { ready, skipped } = review;
  const alone = singlePrivate(keep, skipped);
  const start = (ids: string[]) => {
    if (keep.lists) void sync(reload, keep.lists);
    else act({ op: "keep", ids, alone: !!alone });
    close();
  };
  return (
    <>
      <h3>Keep “{keep.name}” in your vault</h3>
      {alone ? (
        <p data-id="vault-alone">
          This track is private, so playlists leave it out. You can still keep
          this one copy in your vault. It stays private here and in rooms.
        </p>
      ) : (
        <p data-id="vault-ready">
          {ready.length
            ? files(ready.length) + " · " + size(total(ready)) + " to upload"
            : "Nothing to upload"}
        </p>
      )}
      {!alone && <Skipped rows={skipped} />}
      {(alone || ready.length > 0) && <VaultNotice />}
      {keep.lists && (
        <small>
          Sync keeps the playlist order up to date on Selecta. Private tracks,
          cues, grids and notes stay on this computer.
        </small>
      )}
      <div className="selLine">
        <button className="bare" data-id="vault-cancel" onClick={close}>
          Cancel
        </button>
        <span className="grow" />
        {(alone || ready.length > 0 || keep.lists) && (
          <button
            className="primary"
            data-id="vault-keep"
            disabled={busy}
            onClick={() => start(alone ? [alone.id] : ready.map((r) => r.id))}
          >
            {alone
              ? "Keep this private track"
              : ready.length
                ? "Keep " + files(ready.length)
                : "Keep playlist"}
          </button>
        )}
      </div>
    </>
  );
}

export function VaultPanel({
  keep: chosen,
  dropKeep,
  reload,
  run,
  busy,
  moves,
  act,
  landed,
}: {
  keep?: Keep;
  dropKeep: () => void;
  reload: () => void;
  run: Run;
  busy: boolean;
  moves?: Moves;
  act: (request: object) => void;
  /** Changes when a queue has finished. */
  landed: number;
}) {
  const [folders, show] = useState<Folder[]>();
  const [partial, warnPartial] = useState(false);
  const [all, chooseAll] = useState<Keep>();
  const keep = chosen ?? all;
  const moving = !!moves?.running;
  function list() {
    run(async (signal) => {
      const raw = await send<unknown>("selecta_vault", { op: "list" });
      signal.throwIfAborted();
      const shelf = readVault(raw);
      show(shelf.folders);
      warnPartial(!shelf.complete);
    });
  }
  function everything() {
    run(async (signal) => {
      const lists = shareable(await readLibrary());
      signal.throwIfAborted();
      chooseAll({
        name: "All playlists",
        ids: [...new Set(lists.flatMap((l) => l.ids))],
        lists: lists.map((l) => l.key),
      });
    });
  }
  const latest = useRef(list);
  latest.current = list;
  useEffect(() => {
    if (!keep) latest.current();
  }, [keep, landed]);
  if (keep)
    return (
      <KeepReview
        key={keep.name + keep.ids.length}
        keep={keep}
        run={run}
        busy={busy}
        act={act}
        reload={reload}
        close={() => {
          chooseAll(undefined);
          dropKeep();
        }}
      />
    );
  if (!folders)
    return (
      <div className="selEmpty">
        {busy ? (
          <b role="status">Looking in your vault…</b>
        ) : (
          <button data-id="vault-list" onClick={list}>
            <Icon name="reset" /> Try again
          </button>
        )}
      </div>
    );
  const get = (rows: Stored[]) =>
    act({ op: "get", entries: rows.map((r) => r.entry) });
  const filled = folders.filter((f) => f.entries.length);
  return (
    <>
      <div className="selLine selTitle">
        <h3>Vault</h3>
        <button
          className="bare"
          data-id="vault-list"
          disabled={busy}
          onClick={list}
        >
          <Icon name="reset" /> Refresh
        </button>
        <button data-id="vault-keep-all" disabled={busy} onClick={everything}>
          <Icon name="cloud" /> Keep all playlists…
        </button>
      </div>
      {!filled.length && <p>Empty</p>}
      {partial && <small>Shortened list</small>}
      <div className="selVault">
        {filled.map((folder, i) => {
          const away = folder.entries.filter((e) => !e.here);
          return (
            <section key={i}>
              <div className="selLine">
                <b>
                  {folder.name}
                  {folder.owner && " · from " + folder.owner}
                </b>
                <span className="grow" />
                {away.length > 1 && (
                  <button
                    data-id={"vault-get-all-" + i}
                    disabled={busy || moving}
                    onClick={() => get(away)}
                  >
                    Get {files(away.length)} · {size(total(away))}
                  </button>
                )}
              </div>
              <ul className="selHistory">
                {folder.entries.map((entry) => (
                  <li key={entry.entry}>
                    <span>{entry.name}</span>
                    <small>{size(entry.size)}</small>
                    {entry.here ? (
                      <small className="accent">
                        <Icon name="check" size={13} /> On this computer
                      </small>
                    ) : (
                      <button
                        className="bare"
                        data-id="vault-get"
                        disabled={busy || moving}
                        onClick={() => get([entry])}
                      >
                        <Icon name="update" size={14} /> Get
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
