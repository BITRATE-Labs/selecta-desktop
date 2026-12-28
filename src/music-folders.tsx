import { useEffect, useRef, useState } from "react";
import { callBP, type SourceTrack } from "./beatport";
import type { Song } from "./api";
import { Icon } from "./icons";
import "./music-folders.css";

export type MusicStatus = {
  roots: string[];
  prefer: boolean;
  private: boolean;
  matches: number;
  compared: number;
  progress: {
    phase: string;
    total: number;
    done: number;
    checked: number;
    reused: number;
    unreadable: number;
    offline: string[];
    error: string;
    run: number;
  };
};

// The request stays inside Tauri. Navigation neither loads a deck nor
// requests a provider search. A second library pane must not steal focus.
export function useMusicPriority(
  rows: (Song | SourceTrack)[],
  cursor: number,
  active: boolean,
  panel = false,
) {
  const last = useRef("");
  useEffect(() => {
    if (!active || !rows.length) return;
    const handle = window.setTimeout(() => {
      if (!panel && document.querySelector("dialog[open] .bpStudio")) return;
      const index = Math.max(0, cursor);
      const shortlist = [
        ...rows.slice(index, index + 48),
        ...rows.slice(Math.max(0, index - 16), index),
      ];
      const hints = shortlist.map((row) => ({
        id: "path" in row ? row.beatport?.id : row.id,
        title: row.title,
      }));
      const key = JSON.stringify(hints);
      if (last.current === key) return;
      last.current = key;
      void callBP("music_focus", { rows: hints }).catch(() => {
        last.current = "";
      });
    }, 200);
    return () => window.clearTimeout(handle);
  }, [rows, cursor, active, panel]);
}

function activity(s: MusicStatus) {
  const p = s.progress;
  switch (p.phase) {
    case "finding":
      return "Looking for music…";
    case "indexing":
      return (
        "Checking " +
        p.done.toLocaleString() +
        " of " +
        p.total.toLocaleString()
      );
    case "comparing":
      return "Comparing recordings…";
    case "settling":
      return "Waiting for files";
    case "paused":
      return "Paused while decks play";
    case "waiting":
      return "Waiting";
    case "error":
      return "Couldn’t finish checking folders";
    default:
      if (!s.roots.length) return "";
      if (p.offline.length === s.roots.length) return "Waiting for a drive";
      if (!p.total) return "No music found";
      return (
        Math.max(0, p.done - p.unreadable).toLocaleString() + " files checked"
      );
  }
}
type Props = {
  back?: () => void;
  once?: () => void;
  disabled?: boolean;
};
function FolderImport({
  state,
  pending,
  change,
}: {
  state?: MusicStatus;
  pending?: boolean;
  change: (op: string, params?: Record<string, unknown>) => Promise<void>;
}) {
  return (
    <div className="musicIntro">
      <button
        className="primary"
        data-id="music-add"
        disabled={!state || pending}
        onClick={() => change("add")}
      >
        <Icon name="folder" />
        {state?.roots.length ? "Add folders…" : "Choose folders…"}
      </button>
      {state && (
        <label className="folderPrivacy">
          <input
            type="checkbox"
            data-id="music-private"
            disabled={pending}
            checked={state.private}
            onChange={(e) =>
              change("privacy", { enabled: e.currentTarget.checked })
            }
          />
          <span>
            Keep new tracks private
            <small>
              {state.private
                ? "Applies to new files in watched folders."
                : "Room previews can include new tracks."}{" "}
              Existing locks stay in place.
            </small>
          </span>
        </label>
      )}
    </div>
  );
}

export function MusicFolders({ back, once, disabled }: Props) {
  const [state, set] = useState<MusicStatus>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const version = useRef(0);
  useEffect(() => {
    if (busy) return;
    let timer = 0;
    const current = ++version.current;
    let stopped = false;
    async function poll() {
      try {
        const value = await callBP<MusicStatus>("music_status");
        if (stopped || current !== version.current) return;
        set(value);
        const active = ["finding", "indexing", "comparing", "waiting"].includes(
          value.progress.phase,
        );
        timer = window.setTimeout(poll, active ? 600 : 2200);
      } catch (e) {
        if (!stopped && current === version.current) warn(String(e));
      }
    }
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [busy]);
  async function change(op: string, params: Record<string, unknown> = {}) {
    if (busy) return;
    ++version.current;
    wait(true);
    warn("");
    try {
      set(await callBP<MusicStatus>("music_" + op, params));
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  const p = state?.progress;
  const pending = busy || disabled;
  const any = !!state?.roots.length;
  return (
    <div className="musicRoots" data-id="music-folders">
      {back && (
        <div className="musicBack">
          <button className="bare" onClick={back} data-id="music-back">
            ‹ Back to tracks
          </button>
          <h3>Music folders</h3>
        </div>
      )}
      <FolderImport state={state} pending={pending} change={change} />
      {state && (any || p?.error) && (
        <section className="musicSources">
          {state.roots.map((path, index) => {
            const offline = p?.offline.includes(path);
            const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
            return (
              <div className="musicSource" key={path}>
                <Icon name="folder" size={22} />
                <div>
                  <strong>{name}</strong>
                  {offline && (
                    <span className="musicOffline">Drive unavailable</span>
                  )}
                  <small>{path}</small>
                </div>
                <button
                  className="bare"
                  data-id="music-remove"
                  disabled={pending}
                  aria-label={"Stop checking " + path}
                  onClick={() => change("remove", { index, path })}
                >
                  Stop checking
                </button>
              </div>
            );
          })}
          <div className="musicProgress">
            <div role="status" data-id="music-progress">
              <span>{activity(state)}</span>
              {p?.unreadable ? (
                <span className="musicOffline">
                  Skipped {p.unreadable.toLocaleString()}
                </span>
              ) : null}
            </div>
            <button
              data-id="music-check"
              disabled={
                pending ||
                ["waiting", "finding", "indexing", "comparing"].includes(
                  p?.phase ?? "",
                )
              }
              className="bare"
              onClick={() => change("check")}
            >
              <Icon name="reset" size={15} /> Check now
            </button>
          </div>
          {p?.phase === "indexing" && (
            <progress
              max={p.total || 1}
              value={p.done}
              aria-label="Music files checked"
            />
          )}
        </section>
      )}
      {(error || p?.error) && (
        <p className="bad" role="alert">
          {error || p?.error}
        </p>
      )}
      <div className="musicMatch">
        <label className="check">
          <input
            type="checkbox"
            data-id="music-best"
            checked={state?.prefer ?? true}
            disabled={!state || pending}
            onChange={(e) => change("prefer", { enabled: e.target.checked })}
          />
          <strong>Prefer lossless copies</strong>
        </label>
        {state && state.matches > 0 && (
          <small data-id="music-matches">
            {state.matches.toLocaleString()}{" "}
            {state.matches === 1 ? "match" : "matches"}
          </small>
        )}
      </div>
      <div className="musicEnd">
        {once && (
          <button
            className="bare"
            disabled={pending}
            data-id="bp-folder-match"
            onClick={once}
          >
            Check purchases once…
          </button>
        )}
      </div>
    </div>
  );
}
