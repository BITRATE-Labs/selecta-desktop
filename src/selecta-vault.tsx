import { useEffect, useRef, useState } from "react";
import { complain, send } from "./api";
import { Icon } from "./icons";
import { exactId } from "./rekordbox";
import type { Stored } from "./selecta-data";
import { VaultOptions } from "./vault-options";
import { chooseVault, refreshVault, useVault } from "./vault-state";
import { transferNote, type Batch } from "./sync-pause";

/** Tracks someone asked to keep, as the library shows them. */
export type Keep = {
  name: string;
  ids: string[];
  /** Playlists that go to Selecta with their tracks. */
  lists?: string[];
};
export type Moves = {
  running: boolean;
  held?: boolean;
  background: boolean;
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
    if (t.note || t.step === "failed" || t.step === "stopped") {
      const note = t.note || "Stopped";
      reasons.set(note, [...(reasons.get(note) ?? []), t.name]);
    }
  return reasons;
}

function transferProgress(moves: Moves, batch?: Batch) {
  const rows = moves.transfers;
  const now = rows.find((t) => t.step === "working");
  const done = rows.filter((t) => t.step === "done");
  const left = rows.filter((t) => t.step === "failed" || t.step === "stopped");
  const reasons = reasonsFor(rows);
  const label = moves.held
    ? "Sync paused · " + done.length + " of " + files(rows.length) + " complete"
    : !moves.running
      ? done.length +
        " of " +
        files(rows.length) +
        (left.length ? " done" : rows[0].up ? " kept" : " saved")
      : (transferNote(moves, batch) ?? "Preparing files…");
  return { left, reasons, label, now };
}

/** Progress of the queue, whichever tab is open. */
export function Transfers({
  moves,
  act,
  syncing,
  batch,
}: {
  moves: Moves;
  act: (request: object) => void;
  /** Sync has its own Stop. */
  syncing: boolean;
  batch?: Batch;
}) {
  const rows = moves.transfers;
  if (!rows.length) return null;
  const { left, reasons, label, now } = transferProgress(moves, batch);
  const moved = rows.reduce(
    (sum, t) => sum + (t.step === "done" ? t.size : t.done),
    0,
  );
  return (
    <div className="selDownload selMoves" data-id="vault-transfers">
      <div className="selLine">
        <b role="status">{label}</b>
        <span className="grow" />
        {moves.running || moves.held ? (
          <>
            <small>
              {size(moved)} of {size(total(rows))}
            </small>
            {!syncing && !moves.held && (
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
      {moves.running && now && (
        <small>
          {now.name}
          {now.note && " · " + now.note}
        </small>
      )}
      {moves.running && batch && batch.total > 1 && (
        <small>
          Checking {batch.candidates.toLocaleString()} tracks in {batch.total}{" "}
          batches. The file count covers this batch only.
        </small>
      )}
      {(moves.running || moves.held) && (
        <progress
          aria-label="Transfer progress"
          value={moved}
          max={total(rows) || 1}
        />
      )}
      {moves.running && (
        <small>You can close this window while your files sync.</small>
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
      Sharing a folder doesn’t share the audio. To share audio, add tracks to a
      Group on the website. Your cues and beatgrids stay on this computer.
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
  close,
}: {
  keep: Keep;
  run: Run;
  busy: boolean;
  act: (request: object) => void;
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
    if (keep.lists)
      void chooseVault({ playlists: keep.lists, paused: false }).catch(
        complain,
      );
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
  openTracks,
  reviewWhole,
  endReview,
  keep: chosen,
  dropKeep,
  run,
  busy,
  moves,
  act,
  landed,
}: {
  openTracks?: () => void;
  reviewWhole: boolean;
  endReview: () => void;
  keep?: Keep;
  dropKeep: () => void;
  run: Run;
  busy: boolean;
  moves?: Moves;
  act: (request: object) => void;
  /** Changes when a queue has finished. */
  landed: number;
}) {
  const { shelf, member, working } = useVault();
  const [editing, edit] = useState(false);
  const keep = chosen;
  const moving = !!moves?.running || working;
  const list = () =>
    run(async () => {
      await refreshVault();
    });
  const latest = useRef(list);
  latest.current = list;
  useEffect(() => {
    if (!keep && member) latest.current();
  }, [keep, member, landed]);
  const options = (
    <VaultOptions
      initialWhole={reviewWhole}
      open={editing || reviewWhole}
      edit={(open) => {
        if (!open) endReview();
        edit(open);
      }}
    />
  );
  if (editing || reviewWhole) return options;
  if (keep)
    return (
      <KeepReview
        key={keep.name + keep.ids.length}
        keep={keep}
        run={run}
        busy={busy}
        act={act}
        close={dropKeep}
      />
    );
  if (!shelf)
    return (
      <>
        {options}
        <div className="selEmpty">
          {busy ? (
            <b role="status">Looking in your vault…</b>
          ) : (
            <button data-id="vault-list" onClick={list}>
              <Icon name="reset" /> Try again
            </button>
          )}
        </div>
      </>
    );
  const { folders, complete } = shelf;
  const get = (rows: Stored[]) =>
    act({ op: "get", entries: rows.map((r) => r.entry) });
  const filled = folders.filter((f) => f.entries.length);
  return (
    <>
      <div className="selLine selTitle">
        <h3>Vault</h3>
        {openTracks && (
          <button data-id="vault-browse-tracks" onClick={openTracks}>
            <Icon name="library" /> Browse tracks
          </button>
        )}
        <button
          className="bare"
          data-id="vault-list"
          disabled={busy}
          onClick={list}
        >
          <Icon name="reset" /> Refresh
        </button>
      </div>
      {options}
      {!filled.length && complete && <p>Your Vault is empty.</p>}
      {!complete && <small>Shortened list</small>}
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
                    <span data-hint={entry.name}>
                      {entry.credit?.title
                        ? [entry.credit.artist, entry.credit.title]
                            .filter(Boolean)
                            .join(" – ")
                        : entry.name}
                    </span>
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
