import { on } from "./flags";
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
} from "./beatport";

export type Work = (fn: () => Promise<void>) => void;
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
  const [remember, keep] = useState(false),
    [feedback, report] = useState("");
  const { account, folder, task } = activity;
  function connect() {
    work(async () => {
      await callBP("signin", { remember });
      await update();
      await connected();
    });
  }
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
            <small>
              Disconnecting stops downloads. Music and saved playlists stay on
              this computer.
            </small>
          </>
        ) : account.signing ? (
          <>
            <p>
              {account.native
                ? "Finish signing in with your Beatport account in the Windows prompt."
                : "Finish signing in on Beatport’s website."}
            </p>
            <button
              onClick={() => {
                void callBP("cancel_signin")
                  .then(update)
                  .catch((e) => warn(String(e)));
              }}
            >
              Cancel sign-in
            </button>
          </>
        ) : (
          <>
            <p>
              {account.lab
                ? "Practice with the offline Beatport test library."
                : !account.configured
                  ? on("beatport_signin")
                    ? "Sign-in is off in this test profile. You can still match local files."
                    : "Beatport sign-in isn’t in this release yet. You can still match local files."
                  : account.native
                    ? "Use your Beatport account to browse playlists and find tracks. Enter your details in the Windows prompt. Your password isn’t saved."
                    : "Sign in on Beatport’s website to browse your playlists and find tracks."}
            </p>
            {account.canRemember && account.configured && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => keep(e.target.checked)}
                />
                Stay signed in on this computer
              </label>
            )}
            {account.configured && (
              <button
                className="primary"
                data-id="bp-connect"
                disabled={busy}
                onClick={connect}
              >
                {!account.native && <Icon name="outbound" />}
                Sign in to Beatport
              </button>
            )}
          </>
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
