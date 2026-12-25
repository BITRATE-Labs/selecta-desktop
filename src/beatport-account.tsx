import { useState } from "react";
import { PurchaseFolder, type usePurchases } from "./beatport-purchases";
import { Icon } from "./icons";
import {
  callBP,
  info,
  isReady,
  needsReview,
  type Activity,
  type Quality,
  type View,
  type SourceTrack,
  type Sync,
} from "./beatport";

export type Work = (fn: () => Promise<void>) => void;
function when(seconds: number) {
  const d = new Date(seconds * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + time;
}
// The account's playlists, read in the background: progress, last sync,
// Refresh and anything that could not be read.
export function AccountSync({
  sync,
  work,
  update,
  busy,
}: {
  sync: Sync;
  work: Work;
  update: () => Promise<void>;
  busy: boolean;
}) {
  const [open, show] = useState(false);
  const issues = sync.problems.length + (sync.stopped ? 1 : 0);
  return (
    <div className="bpSync" data-id="bp-sync">
      <span role="status">
        {sync.running
          ? sync.waiting
            ? "Beatport asked Selecta to wait · continuing at " +
              when(sync.waiting)
            : sync.total
              ? `Reading playlists ${Math.min(sync.done + 1, sync.total).toLocaleString()} of ${sync.total.toLocaleString()}`
              : "Reading your playlists…"
          : sync.synced
            ? "Playlists synced " + when(sync.synced)
            : "Playlists not synced yet"}
      </span>
      {sync.running && sync.total > 0 && (
        <progress value={sync.done} max={sync.total} />
      )}
      {issues > 0 && (
        <button
          className="bare bpWarn"
          data-id="bp-sync-issues"
          aria-expanded={open}
          onClick={() => show(!open)}
        >
          {issues === 1 ? "1 problem" : issues + " problems"}
        </button>
      )}
      {!sync.running && (
        <button
          className="bare"
          data-id="bp-refresh"
          disabled={busy}
          onClick={() =>
            work(async () => {
              await callBP("sync_now");
              await update();
            })
          }
        >
          <Icon name="reset" size={14} />
          Refresh
        </button>
      )}
      {open && issues > 0 && (
        <ul>
          {sync.stopped && <li>{sync.stopped}</li>}
          {sync.problems.map((p, i) => (
            <li key={i}>
              <b>{p.name}</b> {p.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
export function BeatportSignIn({
  account,
  work,
  busy,
  update,
  connected,
  warn,
  inline = false,
}: {
  account: Activity["account"];
  work: Work;
  busy: boolean;
  update: () => Promise<void>;
  connected?: () => Promise<void>;
  warn: (error: string) => void;
  inline?: boolean;
}) {
  const [remember, keep] = useState(false);
  function connect() {
    work(async () => {
      await callBP("signin", { remember });
      await update();
      await connected?.();
    });
  }

  if (!account.configured)
    return <p>Sign-in is off. You can still link a local file.</p>;
  const destination = account.native ? "the Windows prompt" : "your browser";
  return (
    <div className="bpSignIn">
      {account.signing ? (
        <>
          <p role="status">Finish signing in using {destination}.</p>
          <button
            onClick={() =>
              void callBP("cancel_signin")
                .then(update)
                .catch((e) => warn(String(e)))
            }
          >
            Cancel sign-in
          </button>
        </>
      ) : (
        <>
          <button
            className="primary"
            data-id={inline ? "bp-sign-here" : "bp-connect"}
            data-agent-secret
            disabled={busy}
            onClick={connect}
          >
            <Icon name={account.native ? "disc" : "outbound"} size={16} />
            Sign in to Beatport
          </button>
          <p>
            {account.lab
              ? "Use the offline test library."
              : account.native
                ? "Enter your details in the Windows prompt. Selecta does not save your password."
                : "Continue in your browser, then return to Selecta."}
          </p>
          {account.canRemember && (
            <label className="check">
              <input
                type="checkbox"
                disabled={busy}
                checked={remember}
                onChange={(e) => keep(e.target.checked)}
              />
              Stay signed in on this computer
            </label>
          )}
        </>
      )}
    </div>
  );
}
export function BeatportPreferences({
  purchaseStatus,
  activity,
  quality,
  qualityChange,
  work,
  update,
  connected,
  warn,
  busy,
}: {
  purchaseStatus: ReturnType<typeof usePurchases>;
  activity: Activity;
  quality: Quality;
  qualityChange: (q: Quality) => void;
  work: Work;
  update: () => Promise<void>;
  connected: () => Promise<void>;
  warn: (error: string) => void;
  busy: boolean;
}) {
  const [feedback, report] = useState(""),
    [checked, note] = useState("");
  const { account, folder, task } = activity;
  return (
    <section className="bpPreferences">
      <div>
        <h3>Beatport account</h3>
        {account.signed ? (
          <>
            <p>
              <span className="bpLight" />
              Signed in
              {account.remember ? " on this computer" : " for this session"}
            </p>
            <AccountSync
              sync={activity.sync}
              work={work}
              update={update}
              busy={busy}
            />
            <div className="bpLine">
              <button
                data-id="bp-disconnect"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    await callBP("disconnect");
                    await update();
                  })
                }
              >
                Disconnect
              </button>
              <button
                data-id="bp-check"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    const r = await callBP<{
                      steps: {
                        ok?: boolean;
                        status?: number;
                        error?: string;
                      }[];
                    }>("check");
                    const failed = r.steps.filter(
                      (s) =>
                        s.ok === false || s.error || (s.status ?? 200) !== 200,
                    ).length;
                    note(
                      (failed
                        ? `Connection check: ${failed} of ${r.steps.length} steps failed.`
                        : "Connection check finished.") +
                        " The result is in Help → Diagnostics.",
                    );
                  })
                }
              >
                Beatport connection check
              </button>
            </div>
            <small data-id="bp-check-result">
              {checked ||
                "Disconnecting stops downloads. Music and saved playlists stay on this computer."}
            </small>
          </>
        ) : (
          <BeatportSignIn
            account={account}
            work={work}
            busy={busy}
            update={update}
            connected={connected}
            warn={warn}
          />
        )}
        <hr />
        <PurchaseFolder
          notice={purchaseStatus}
          folder={activity.purchases}
          busy={busy}
          update={update}
          work={work}
        />
      </div>
      <div>
        <h3>Local copies</h3>
        <p>
          Use the linked file on each load. Choose another copy from the track’s
          menu whenever you need to.
        </p>
        <label>
          Download quality
          <select
            value={quality}
            aria-label="Download quality"
            onChange={(e) => qualityChange(e.target.value as Quality)}
          >
            <option value="lossless">Best available</option>
            <option value="high">AAC 256 kbps</option>
            <option value="medium">AAC 128 kbps</option>
          </select>
        </label>
        <small>
          Actual quality depends on the file Beatport returns. New downloads are
          private in rooms.
        </small>
        <hr />
        <h3>Save app downloads to</h3>
        <code>{folder}</code>
        <div className="bpLine">
          <button
            data-id="bp-folder"
            disabled={busy || task.active}
            onClick={() =>
              work(async () => {
                await callBP("folder");
                report("");
                await update();
              })
            }
          >
            <Icon name="folder" />
            Choose…
          </button>
          <button
            data-id="bp-scan"
            disabled={busy || task.active}
            onClick={() =>
              work(async () => {
                const r = await callBP<{
                  count: number;
                  errors: number;
                  skipped: number;
                }>("scan");
                report(
                  r.count +
                    " recognized · " +
                    r.skipped +
                    " skipped" +
                    (r.errors ? " · " + r.errors + " unreadable" : ""),
                );
                await update();
              })
            }
          >
            <Icon name="reset" />
            Check downloads
          </button>
        </div>
        <small>
          {feedback ||
            "Checks this folder for Beatport IDs. For automatic matching across subfolders, use Library → Music folders."}
        </small>
      </div>
    </section>
  );
}
export function Downloads({
  activity,
  work,
  update,
  quality,
  library,
  busy,
  locate,
}: {
  activity: Activity;
  work: Work;
  update: () => Promise<void>;
  quality: Quality;
  library?: View;
  busy: boolean;
  locate: (track: SourceTrack) => void;
}) {
  const { task: t, waiting, account } = activity,
    done = t.complete + t.skipped + t.errors.length,
    paused = !t.active && waiting.length > 0;
  const control = (op: "pause" | "cancel" | "resume") =>
    work(async () => {
      await callBP(op);
      await update();
    });
  // A user can link a different file or reconnect a drive between attempts.
  // Preserve the history but never send a resolved or ambiguous edit back.
  const issues = t.errors.map(({ id, recording, message }) => {
    const song = library?.byId.get(id);
    // A replacement may only have a filename. Keep the requested title here,
    // then show the chosen file in the recording details.
    const track =
      recording?.id === id ? recording : song ? info(song) : undefined;
    return {
      id,
      track,
      message,
      resolved: isReady(song),
      review: needsReview(song),
    };
  });
  const resolved = issues.filter((i) => i.resolved).length;
  const retry = issues.filter((i) => !i.resolved && !i.review).map((i) => i.id);
  return (
    <section className="bpDownloads">
      <div className="bpLine">
        <h3>
          {t.active
            ? t.cancelling
              ? "Stopping…"
              : t.checking
                ? "Checking audio"
                : "Downloading"
            : !t.total
              ? "No downloads yet"
              : paused
                ? "Queue paused"
                : done < t.total
                  ? "Queue stopped"
                  : "Queue finished"}
        </h3>
        {t.active && (
          <button
            data-id="bp-pause"
            disabled={busy || t.cancelling}
            onClick={() => control("pause")}
          >
            Pause
          </button>
        )}
        {paused && account.signed && (
          <button
            className="primary"
            data-id="bp-resume"
            disabled={busy || !!activity.scan?.active}
            onClick={() => control("resume")}
          >
            Resume {waiting.length.toLocaleString()}{" "}
            {waiting.length === 1 ? "track" : "tracks"}
          </button>
        )}
        {(paused || t.active) && (
          <button
            className="bare"
            data-id="bp-stop"
            disabled={busy || t.cancelling}
            onClick={() => control("cancel")}
          >
            {paused ? "Clear waiting tracks" : "Stop queue"}
          </button>
        )}
      </div>
      {t.total > 0 && (
        <>
          <progress value={done} max={t.total} />
          <small>
            {t.complete} saved · {t.skipped + resolved} on disk ·{" "}
            {t.errors.length - resolved} unresolved
            {!t.active && !paused && done < t.total
              ? " · " + (t.total - done) + " stopped"
              : ""}
          </small>
        </>
      )}
      {t.current && (
        <div className="bpNow">
          <Icon name="disc" size={22} />
          <strong>{t.title || "Beatport #" + t.current}</strong>
          <small>{(t.bytes / 1048576).toFixed(1)} MB</small>
        </div>
      )}
      {paused ? (
        <p>
          Waiting tracks stay here until you close the app or disconnect.
          Completed files stay on disk.
        </p>
      ) : (
        waiting.length > 0 && <p>{waiting.length} waiting</p>
      )}
      {!t.total && (
        <p>
          Download a track or the missing files in a playlist. You can keep
          mixing while the queue runs.
        </p>
      )}
      {!!issues.length && (
        <>
          <div className="bpIssues">
            {issues.map(({ id, track, message, resolved, review }) => (
              <div className="bpFault" data-issue={id} key={id}>
                <div>
                  <strong>{track?.title || "Beatport #" + id}</strong>
                  {track && (
                    <small>
                      {track.artist}
                      {track.artist && " · "}#{id}
                    </small>
                  )}
                </div>
                {resolved ? (
                  <span className="bpGreen" data-id={"bp-fixed-" + id}>
                    <Icon name="check" /> Local copy ready
                  </span>
                ) : (
                  <span>{message}</span>
                )}
                {track ? (
                  <button
                    disabled={busy}
                    data-id={"bp-resolve-" + id}
                    onClick={() => locate(track)}
                  >
                    <Icon name={resolved ? "library" : "folder"} />
                    {resolved ? "View file" : review ? "Review" : "Find file"}
                  </button>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() =>
                      work(() => callBP("open", { page: "store", track: id }))
                    }
                  >
                    <Icon name="disc" /> Open track
                  </button>
                )}
              </div>
            ))}
          </div>
          {!t.active && !paused && !!retry.length && account.signed && (
            <button
              data-id="bp-retry"
              disabled={busy}
              onClick={() =>
                work(async () => {
                  await callBP("download", {
                    tracks: retry,
                    quality,
                  });
                  await update();
                })
              }
            >
              <Icon name="reset" />
              Retry {retry.length.toLocaleString()}{" "}
              {retry.length === 1 ? "download" : "downloads"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function BeatportAcquire({
  id,
  activity,
  busy,
  work,
  download,
  ready,
  warn,
}: {
  id: string;
  activity: Activity;
  busy: boolean;
  work: Work;
  download: (ids: string[]) => void;
  ready: () => Promise<void>;
  warn: (message: string) => void;
}) {
  return activity.account.signed ? (
    <button
      className="primary"
      data-id="bp-download"
      disabled={
        busy ||
        activity.task.cancelling ||
        activity.task.current === id ||
        activity.waiting.includes(id)
      }
      onClick={() => download([id])}
    >
      <Icon name="update" />
      {activity.task.current === id
        ? "Downloading…"
        : activity.waiting.includes(id)
          ? "Queued"
          : "Download track"}
    </button>
  ) : (
    <BeatportSignIn
      inline
      account={activity.account}
      busy={busy}
      work={work}
      update={ready}
      warn={warn}
    />
  );
}
