import { useState } from "react";
import { send } from "./api";
import type { Playlist } from "./selecta-data";

export function PlaylistInvite({
  playlist,
  member,
  busy,
  work,
  refused,
}: {
  playlist: Playlist;
  member: string;
  busy: boolean;
  work: (value: boolean) => void;
  refused: (error: unknown) => void;
}) {
  const [url, setUrl] = useState("");
  const [message, notice] = useState("");
  const [confirm, ask] = useState(false);
  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      notice("Link copied");
    } catch {
      notice("Select and copy the link below.");
    }
  }
  async function request(action: "create" | "revoke") {
    if (busy) return;
    work(true);
    notice("");
    try {
      const answer = await send<{ url: string } | { revoked: number }>(
        "selecta",
        {
          op: "friend_playlist_link",
          member,
          crateId: playlist.id,
          expectedRevision: playlist.revision,
          action,
        },
      );
      if ("url" in answer) {
        setUrl(answer.url);
        await copy(answer.url);
      } else {
        setUrl("");
        notice(answer.revoked ? "Unused links revoked" : "No unused links");
      }
      ask(false);
    } catch (e) {
      notice(String(e));
      refused(e);
    } finally {
      work(false);
    }
  }
  return (
    <div className="selInvite" data-agent-secret>
      {confirm ? (
        <>
          <p>
            Revoke all unused links for this playlist? Current viewers keep
            access.
          </p>
          <div className="selLine">
            <button disabled={busy} onClick={() => ask(false)}>
              Cancel
            </button>
            <button
              data-id="revoke-playlist-links"
              className="dangerAction"
              disabled={busy}
              onClick={() => void request("revoke")}
            >
              Revoke links
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="selLine">
            <button
              data-id="copy-playlist-link"
              disabled={busy}
              onClick={() => void request("create")}
            >
              {url ? "Create another link" : "Copy invite link"}
            </button>
            <small>One viewer · Expires in 7 days</small>
            <button className="bare" disabled={busy} onClick={() => ask(true)}>
              Revoke unused links
            </button>
          </div>
          {message && <small role="status">{message}</small>}
          {url && (
            <div className="selLine">
              <input
                aria-label="Playlist invite link"
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                readOnly
              />
              <button disabled={busy} onClick={() => void copy(url)}>
                Copy
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
