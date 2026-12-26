import { useState } from "react";
import type { Song } from "./api";
import { soundCloudFrame, soundCloudPlaylistFrame } from "./soundcloud-frame";

export function SoundCloudPlayer(props: { song: Song } | { playlist: string }) {
  const [selected, select] = useState<string>();
  const src =
    "song" in props
      ? soundCloudFrame(props.song.id)
      : soundCloudPlaylistFrame(props.playlist);
  if (!src) return null;
  const open = "song" in props || selected === src;
  return (
    <div className="soundCloudPlayer">
      {"playlist" in props && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => select(open ? undefined : src)}
        >
          {open ? "Close player" : "Browse in SoundCloud player"}
        </button>
      )}
      {open && (
        <>
          <p>
            Plays through system audio, outside Selecta’s mix and cue. Desktop
            capture can still pick it up.
          </p>
          <iframe
            aria-label={
              "song" in props
                ? "SoundCloud player for " + props.song.title
                : "SoundCloud playlist player"
            }
            className={"playlist" in props ? "setPlayer" : undefined}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
            src={src}
          />
          {"song" in props && (
            <small>
              If SoundCloud restricts playback, link a local copy instead.
            </small>
          )}
        </>
      )}
    </div>
  );
}
