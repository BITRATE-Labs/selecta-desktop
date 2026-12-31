import { Empty } from "./empty";
import { Icon } from "./icons";
import { Sharing } from "./selecta-share";
import { size, type Moves } from "./selecta-vault";
import type { Row, Preview, Stored, downloads } from "./selecta-data";
type Review = {
  inLibrary?: () => void;
  member?: string | null;
  preview: Preview;
  files: ReturnType<typeof downloads>;
  waiting: boolean;
  stale: boolean;
  job?: string;
  moves?: Moves;
  progress: string;
  queue: (waiting: boolean) => void;
  link: (row: Row) => void;
  act: (request: object) => void;
  download: () => void;
  stop: () => void;
  open: (id: string) => void;
  refused: (error: unknown) => void;
};

function status(row: Row, canDownload: boolean) {
  switch (row.reason) {
    case "missing":
      return row.stored
        ? "In your vault"
        : canDownload
          ? "Available to download"
          : "Missing file";
    case "platform":
      return "Reference only";
    case "unavailable":
      return "Unavailable";
    case "unverified":
      return "Edit unknown";
    default:
      return row.beatportId ? "Linked Beatport file" : "Exact match";
  }
}
function serviceLabel(service?: string) {
  switch (service?.toLowerCase()) {
    case "beatport":
      return "Beatport";
    case "tidal":
      return "TIDAL";
    default:
      return service || "Streaming service";
  }
}

function Steps({
  rows,
  available,
  choose,
}: {
  rows: Row[];
  available: Set<string>;
  choose?: (row: Row) => void;
}) {
  return (
    <ol className="selTracks" aria-label="Playlist order" tabIndex={0}>
      {rows.map((row) => (
        <li
          key={row.entryId}
          data-match={
            row.fileSha && available.has(row.fileSha)
              ? "available"
              : (row.reason ?? "exact")
          }
        >
          <span className="selPosition">{row.position + 1}</span>
          <div>
            <b>{row.title || "Unavailable track"}</b>
            {row.artist && <small>{row.artist}</small>}
            {row.platformId && <small>{serviceLabel(row.service)}</small>}
          </div>
          {row.beatportId && row.reason === "platform" ? (
            <button
              className="bare"
              disabled={!choose}
              data-id="selecta-beatport"
              onClick={() => choose?.(row)}
            >
              <Icon name="disc" size={14} />
              Find file…
            </button>
          ) : (
            <span className="selResult">
              {!row.reason && <Icon name="check" size={14} />}
              {status(row, !!row.fileSha && available.has(row.fileSha))}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function PlaylistReview(props: Review) {
  const {
    member,
    preview,
    waiting,
    queue,
    job,
    link,
    stale,
    files,
    refused,
    open,
  } = props;
  const pending = preview.rows.filter((row) => row.reason);
  const stored = [
    ...new Map(
      preview.rows.flatMap((r) =>
        r.stored ? [[r.stored.entry, r.stored]] : [],
      ),
    ).values(),
  ];
  return (
    <>
      <Sharing
        playlist={preview.playlist}
        member={member}
        refused={refused}
        refresh={() => open(preview.playlist.id)}
      />
      <div className="selLine selTitle">
        <h3>{preview.playlist.name}</h3>
        {props.inLibrary && (
          <button
            type="button"
            data-id="selecta-in-library"
            onClick={props.inLibrary}
            disabled={!!job}
          >
            <Icon name="library" />
            Show in library
          </button>
        )}
        <button
          className="bare"
          data-id="selecta-refresh"
          disabled={!!job}
          onClick={() => open(preview.playlist.id)}
        >
          <Icon name="reset" />
          Refresh
        </button>
        <div className="selLine selFilters">
          <button
            data-id="selecta-all"
            disabled={!!job}
            aria-pressed={!waiting}
            onClick={() => queue(false)}
          >
            All {preview.rows.length}
          </button>
          {!!pending.length && (
            <button
              data-id="selecta-waiting"
              disabled={!!job}
              aria-pressed={waiting}
              onClick={() => queue(true)}
            >
              Unmatched {pending.length}
            </button>
          )}
          <small className="sr" data-id="selecta-count">
            {preview.ids.length} ready
          </small>
        </div>
      </div>
      {preview.rows.length ? (
        <Steps
          key={waiting ? "later" : "all"}
          rows={waiting ? pending : preview.rows}
          choose={job || stale ? undefined : link}
          available={new Set(files.map((file) => file.fileSha))}
        />
      ) : (
        <Empty icon="playlist" name="No tracks" />
      )}
      <GetFiles {...props} stored={stored} pending={pending} />
    </>
  );
}

function GetFiles({
  files,
  stored,
  pending,
  moves,
  act,
  job,
  download,
  stop,
  stale,
  progress,
}: Review & { stored: Stored[]; pending: Row[] }) {
  return (
    <>
      {stored.length > 0 && (
        <div className="selLine selDownload">
          <span className="grow" />
          <button
            disabled={!!job || moves?.running}
            data-id="selecta-vault-get"
            onClick={() =>
              act({
                op: "get",
                entries: stored.map((s) => s.entry),
              })
            }
          >
            Get {stored.length} {stored.length === 1 ? "file" : "files"} ·{" "}
            {size(stored.reduce((sum, s) => sum + s.size, 0))}
          </button>
        </div>
      )}
      {files.length > 0 ? (
        <div className="selLine selDownload">
          <span className="grow" />
          {job === "download" ? (
            <>
              <b role="status">{progress}</b>
              <button onClick={stop} data-id="selecta-stop">
                Stop
              </button>
            </>
          ) : (
            <button
              disabled={!!job || stale}
              data-id="selecta-download"
              onClick={download}
            >
              Download {files.length} {files.length === 1 ? "file" : "files"} ·{" "}
              {(
                files.reduce((total, f) => total + f.sizeBytes, 0) / 1048576
              ).toFixed(1)}{" "}
              MB
            </button>
          )}
        </div>
      ) : (
        !!pending.length && (
          <small>
            {pending.some((row) => row.reason === "missing") &&
              "Add missing files to your library, then refresh."}
          </small>
        )
      )}
    </>
  );
}
