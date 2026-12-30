import { useEffect, useState } from "react";
import { clock, HZ, send } from "./api";
import { Pop } from "./widgets";
import {
  confirmUpload,
  receivedUpload,
  recordingKey,
  uploadPage,
  uploadRange,
  type SetRange,
  type SetSource,
  type Upload,
  type Uploads,
} from "./soundcloud-uploads";
import "./soundcloud-set.css";

type Props = {
  take: SetSource;
  title: string;
  range?: SetRange;
  close: () => void;
  onSaved?: () => void;
};
type Session = {
  configured: boolean;
  connected: boolean;
  external: boolean;
  hasLinks: boolean;
};
type Progress = { sent: number; total: number; cancelled: boolean };
type Choice = "upload" | "unlink" | "disconnect" | Upload;
const firstPage = { query: "", offset: 0 };

function request<T>(action: string, fields?: Record<string, unknown>) {
  return send<T>("soundcloud_set", { action, ...fields });
}

function TrackLabel({ track }: { track: Upload }) {
  return (
    <span className="scTrack">
      <strong dir="auto">{track.title}</strong>
      <small>
        {[
          track.created,
          track.duration != null && clock((track.duration / 1000) * HZ),
          track.sharing,
        ]
          .filter(Boolean)
          .join(" · ")}
      </small>
    </span>
  );
}

function UploadList({
  collection,
  choose,
  page: { query, offset },
  navigate,
}: {
  collection: Uploads;
  choose: (row: Upload) => void;
  page: typeof firstPage;
  navigate: (next: typeof firstPage) => void;
}) {
  const { count, rows } = uploadPage(collection.tracks, query, offset);
  if (!collection.tracks.length) return <p>No uploads in this account.</p>;
  return (
    <>
      <input
        type="search"
        placeholder="Find an upload by title"
        aria-label="Search SoundCloud uploads"
        value={query}
        onChange={(e) => navigate({ query: e.target.value, offset: 0 })}
      />
      <div className="scActions">
        <span>
          {count
            ? [offset + 1, offset + rows.length].join(" to ") + " of " + count
            : "No matches"}
        </span>
        {count > 40 && (
          <div className="scButtons">
            <button
              disabled={!offset}
              onClick={() => navigate({ query, offset: offset - 40 })}
            >
              Previous
            </button>
            <button
              disabled={offset + 40 >= count}
              onClick={() => navigate({ query, offset: offset + 40 })}
            >
              Next
            </button>
          </div>
        )}
      </div>
      {!!rows.length && (
        <div
          className="scUploads"
          key={offset + query}
          role="group"
          aria-label="Your SoundCloud uploads"
        >
          {rows.map((row) => (
            <button
              key={row.urn}
              disabled={collection.linked === row.urn}
              onClick={() => choose(row)}
            >
              <TrackLabel track={row} />
              <span>{collection.linked === row.urn ? "Linked" : "Link…"}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function UploadForm({
  title,
  range,
  take,
  cancel,
  submit,
}: Pick<Props, "title" | "take"> & {
  range: SetRange;
  cancel: () => void;
  submit: (draft: NonNullable<ReturnType<typeof confirmUpload>>) => void;
}) {
  const [name, rename] = useState(title);
  const [rights, agree] = useState(false);
  const draft = confirmUpload(name, range, rights);
  return (
    <>
      <label>
        Title on SoundCloud
        <input
          value={name}
          maxLength={100}
          aria-invalid={name.trim().length > 100 || undefined}
          onChange={(e) => rename(e.target.value)}
        />
        {name.trim().length > 100 && (
          <small>Shorten this title to 100 characters.</small>
        )}
      </label>
      <p>
        {take.info.wav ? "Recorded master" : "Recreated stereo mix"} ·{" "}
        {clock(range.start, true)} to {clock(range.end, true)} ·{" "}
        {Math.ceil(((range.end - range.start) * 8 + 44) / 1e6)} MB
      </p>
      <p>
        SoundCloud receives the title and all audio in this range, including any
        private tracks and live inputs in the mix. The new upload starts private
        with downloads off. You can publish it on SoundCloud later.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={rights}
          onChange={(e) => agree(e.target.checked)}
        />
        I have permission to upload all audio in this set.
      </label>
      <div className="scActions">
        <button onClick={cancel}>Cancel</button>
        <button
          className="primary"
          disabled={!draft}
          onClick={() => {
            if (draft) submit(draft);
          }}
        >
          Upload privately
        </button>
      </div>
    </>
  );
}

function UploadProgress() {
  const [state, show] = useState<Progress | null>(null);
  const [error, warn] = useState("");
  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function read() {
      try {
        const next = await request<Progress | null>("progress");
        if (!stopped) show(next);
      } catch {
        // The upload command owns the result, even if a progress poll failed.
      }
      if (!stopped) timer = window.setTimeout(read, 500);
    }
    void read();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);
  const waiting = state?.total && state.sent >= state.total;
  return (
    <div className="scActions">
      <span role="status">
        {state?.cancelled
          ? "Cancelling…"
          : waiting
            ? "Waiting for SoundCloud…"
            : state?.total
              ? "Uploading privately · " +
                Math.floor((100 * state.sent) / state.total) +
                "%"
              : "Preparing the stereo mix…"}
      </span>
      {state && !waiting && (
        <button
          disabled={state.cancelled}
          onClick={() =>
            void request<Progress | null>("cancel")
              .then(show)
              .catch((e) => warn(String(e)))
          }
        >
          Cancel upload
        </button>
      )}
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
    </div>
  );
}

function available(take: SetSource, range?: SetRange) {
  if (!range) return "Check the set range in Review before uploading.";
  if ((range.end - range.start) * 8 + 44 > 4e9)
    return "This WAV exceeds 4 GB. Save a shorter range in Review.";
  if (!take.info.wav && !take.complete)
    return "Open this set in Review with all original tracks to upload a recreated mix.";
}

const uploading = "Uploading…";
const loading = "Loading your uploads…";

export function SoundCloudSet({ take, title, range, close, onSaved }: Props) {
  const [recording] = useState(() => recordingKey(take));
  const [cut] = useState(() => uploadRange(take, range));
  const [session, status] = useState<Session>();
  const [collection, show] = useState<Uploads>();
  const [choice, pick] = useState<Choice>();
  const [page, navigate] = useState(firstPage);
  const [busy, wait] = useState("Checking SoundCloud…");
  const [error, warn] = useState("");
  const [notice, tell] = useState("");
  const linked = collection?.tracks.find((t) => t.urn === collection.linked);
  const issue = available(take, cut);

  useEffect(() => {
    let stopped = false;
    async function open() {
      try {
        const state = await request<Session>("check");
        if (stopped) return;
        status(state);
        if (state.connected) {
          wait(loading);
          const result = await request<Uploads>("browse", { recording });
          if (!stopped) show(result);
        }
      } catch (e) {
        if (!stopped) warn(String(e));
      } finally {
        if (!stopped) wait("");
      }
    }
    void open();
    return () => {
      stopped = true;
    };
  }, [recording]);

  function choose(next?: Choice) {
    warn("");
    tell("");
    pick(next);
  }

  async function run(label: string, work: () => Promise<void>) {
    if (busy) return;
    wait(label);
    choose(undefined);
    try {
      await work();
    } catch (e) {
      warn(String(e));
    } finally {
      wait("");
    }
  }

  function load(connect: boolean) {
    void run(
      connect ? "Finish signing in in your browser…" : loading,
      async () => {
        show(undefined);
        navigate(firstPage);
        if (connect) {
          await send("soundcloud_connect");
          status(await request<Session>("check"));
          wait(loading);
        }
        show(await request<Uploads>("browse", { recording }));
      },
    );
  }

  function disconnect() {
    void run("Disconnecting…", async () => {
      show(undefined);
      try {
        await request("disconnect", { confirm: true });
        tell("Disconnected. Your SoundCloud uploads are unchanged.");
        onSaved?.();
      } finally {
        status(await request<Session>("check"));
      }
    });
  }

  const fields = {
    recording,
    account: collection?.account.urn,
    expected: collection?.linked,
  };
  function link(track?: Upload) {
    if (!collection) return;
    void run("Saving link…", async () => {
      const saved = await request<Upload | null>(track ? "link" : "unlink", {
        ...fields,
        track: track?.urn,
      });
      show({ ...collection, linked: saved?.urn ?? null });
      tell(
        saved
          ? "Linked to this recording."
          : "Link removed. Your SoundCloud upload is unchanged.",
      );
      onSaved?.();
    });
  }

  function upload(draft: NonNullable<ReturnType<typeof confirmUpload>>) {
    if (!collection) return;
    void run(uploading, async () => {
      const result = await request<{ track: Upload; saved: boolean }>(
        "upload",
        { ...fields, draft },
      );
      show(receivedUpload(collection, result.track, result.saved));
      navigate(firstPage);
      if (result.saved) {
        tell(
          "SoundCloud accepted your private upload for processing. Linked to this recording.",
        );
        onSaved?.();
      } else {
        warn(
          "SoundCloud accepted the upload, but Selecta couldn’t save the link. Link the new upload below instead of uploading again.",
        );
      }
    });
  }

  return (
    <Pop
      title="SoundCloud"
      close={close}
      scrollBody
      dismissal={
        busy && busy !== loading ? "locked" : choice ? "explicit" : "any"
      }
    >
      <div className="scSet" data-agent-secret>
        <div className="scHeading">
          <strong dir="auto">{title}</strong>
          {collection && (
            <span>
              Connected as <bdi>{collection.account.name}</bdi>
            </span>
          )}
        </div>
        {error && (
          <p role="alert" className="bad">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {busy === uploading ? (
          <UploadProgress />
        ) : busy ? (
          <p role="status">{busy}</p>
        ) : choice === "upload" && cut ? (
          <UploadForm
            title={title}
            take={take}
            range={cut}
            cancel={() => choose(undefined)}
            submit={upload}
          />
        ) : choice === "disconnect" ? (
          <>
            <p>
              Disconnect SoundCloud and clear all SoundCloud set links in this
              profile? Your recordings and uploads stay in place.
            </p>
            {session?.external && (
              <p>
                Remove the test grant before restarting Selecta to stay
                disconnected.
              </p>
            )}
            <div className="scActions">
              <button onClick={() => choose(undefined)}>Cancel</button>
              <button onClick={disconnect}>Disconnect and clear links</button>
            </div>
          </>
        ) : choice === "unlink" || typeof choice === "object" ? (
          <>
            {choice !== "unlink" && <TrackLabel track={choice} />}
            <p>
              {choice === "unlink"
                ? "Remove the link from this recording?"
                : collection?.linked
                  ? "Replace this recording’s SoundCloud link?"
                  : "Link this SoundCloud upload to the recording?"}{" "}
              Only the local link changes.
            </p>
            <div className="scActions">
              <button onClick={() => choose(undefined)}>Cancel</button>
              <button
                className="primary"
                onClick={() => link(choice === "unlink" ? undefined : choice)}
              >
                {choice === "unlink"
                  ? "Unlink"
                  : collection?.linked
                    ? "Replace link"
                    : "Link upload"}
              </button>
            </div>
          </>
        ) : (
          <>
            {collection ? (
              <>
                {collection.linked ? (
                  <div className="scCurrent scActions">
                    <span>Linked upload</span>
                    {linked ? (
                      <TrackLabel track={linked} />
                    ) : (
                      <span>Upload unavailable</span>
                    )}
                    {linked && (
                      <button
                        onClick={() =>
                          void run("Opening SoundCloud…", () =>
                            request("open", fields),
                          )
                        }
                      >
                        Open on SoundCloud
                      </button>
                    )}
                    <button onClick={() => choose("unlink")}>Unlink…</button>
                  </div>
                ) : issue ? (
                  <p>{issue}</p>
                ) : (
                  <button className="primary" onClick={() => choose("upload")}>
                    Upload this set…
                  </button>
                )}
                <UploadList
                  collection={collection}
                  choose={choose}
                  page={page}
                  navigate={navigate}
                />
              </>
            ) : session?.configured ? (
              <>
                <p>
                  Connect to see your uploads and link one to this recording.
                  Sending audio requires a separate confirmation.
                </p>
                {session.external && error && (
                  <p>
                    For an expired test grant, replace it or remove it and
                    restart Selecta.
                  </p>
                )}
                <button className="primary" onClick={() => load(true)}>
                  Connect with SoundCloud
                </button>
              </>
            ) : session ? (
              <>
                <p>
                  This copy needs a local SoundCloud app registration to
                  connect.
                  {take.info.wav &&
                    take.info.replay &&
                    " You can still save a WAV and description in Review under Tracklist."}
                </p>
                <button
                  onClick={() =>
                    void run("Opening the setup guide…", () => request("setup"))
                  }
                >
                  SoundCloud setup guide
                </button>
              </>
            ) : null}
            <div className="scActions">
              {(collection || session?.connected) && (
                <button onClick={() => load(false)}>Refresh uploads</button>
              )}
              {(session?.connected || session?.hasLinks || collection) && (
                <button className="bare" onClick={() => choose("disconnect")}>
                  Disconnect…
                </button>
              )}
              <button onClick={close}>Done</button>
            </div>
          </>
        )}
      </div>
    </Pop>
  );
}
