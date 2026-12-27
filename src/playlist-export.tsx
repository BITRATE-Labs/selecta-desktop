import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { complain, send } from "./api";
import type { Playlist } from "./music";
import { Pop } from "./widgets";
import "./playlist-export.css";

type Exported = {
  name: string;
  path: string;
  rows: number;
  files: number;
  analysis: number;
  references: number;
  missing: number;
};

function count(n: number, label: string) {
  return n.toLocaleString() + " " + label + (n === 1 ? "" : "s");
}

function summary(result: Exported, audio: boolean, analysis: boolean) {
  return [
    count(result.rows, "track"),
    audio && count(result.files, "audio file"),
    analysis && count(result.analysis, "track") + " with analysis",
    result.references > 0 && count(result.references, "provider link"),
    result.missing > 0 && count(result.missing, "track") + " missing audio",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function PlaylistExport({
  list,
  copy,
  close,
}: {
  list: Playlist;
  copy?: () => void;
  close: () => void;
}) {
  const [audio, setAudio] = useState(true);
  const [analysis, setAnalysis] = useState(true);
  const [busy, wait] = useState(false);
  const [result, saved] = useState<Exported>();
  const [error, warn] = useState("");
  const dismissed = useRef(false);
  useEffect(() => {
    dismissed.current = false;
    return () => {
      dismissed.current = true;
    };
  }, []);
  async function save() {
    warn("");
    wait(true);
    try {
      const done = await send<Exported | null>("playlist_export", {
        key: list.key,
        audio,
        analysis,
      });
      if (!done) return;
      if (dismissed.current)
        complain(
          "Exported " + done.name + " · " + summary(done, audio, analysis),
        );
      else saved(done);
    } catch (e) {
      if (dismissed.current) complain(e);
      else warn(String(e));
    } finally {
      wait(false);
    }
  }
  if (copy) {
    return createPortal(
      <Pop title="Export playlist" close={close}>
        <div className="playlistReview">
          <strong>{list.name}</strong>
          <p>Copy it to your playlists first, then export the copy.</p>
          <div className="line">
            <button onClick={close}>Cancel</button>
            <span className="grow" />
            <button className="primary" onClick={copy}>
              Copy to my playlists…
            </button>
          </div>
        </div>
      </Pop>,
      document.body,
    );
  }
  return createPortal(
    <Pop title={result ? "Playlist exported" : "Export playlist"} close={close}>
      <div className="playlistReview playlistExport">
        <strong>{result?.name ?? list.name}</strong>
        {result ? (
          <>
            <div role="status">{summary(result, audio, analysis)}</div>
            <small>{result.path}</small>
          </>
        ) : (
          <>
            <p>{count(list.ids.length, "track")}</p>
            <div className="exportChoices">
              <label className="check">
                <input
                  type="checkbox"
                  checked={audio}
                  disabled={busy}
                  onChange={(e) => setAudio(e.currentTarget.checked)}
                />
                <b>Include audio files</b>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={analysis}
                  disabled={busy}
                  onChange={(e) => setAnalysis(e.currentTarget.checked)}
                />
                <span>
                  <b>Include analysis</b>
                  <small>Grids, cues, phrases</small>
                </span>
              </label>
            </div>
            {busy && (
              <div role="status" className="line">
                <progress aria-label="Exporting playlist" /> Exporting…
              </div>
            )}
            {error && (
              <p role="alert" className="bad">
                {error}
              </p>
            )}
          </>
        )}
        <div className="line">
          {!result && !busy && <button onClick={close}>Cancel</button>}
          <span className="grow" />
          {result || busy ? (
            <button className="primary" onClick={close}>
              {busy ? "Run in background" : "Done"}
            </button>
          ) : (
            <button
              className="primary"
              data-id="export-playlist-save"
              onClick={() => void save()}
            >
              Save package…
            </button>
          )}
        </div>
      </div>
    </Pop>,
    document.body,
  );
}
