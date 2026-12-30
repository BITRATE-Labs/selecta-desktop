import { createRoot } from "react-dom/client";
import { complain, type Song, type Role } from "./api";
import { Pop } from "./widgets";
import { exactId } from "./rekordbox";
import {
  sharedOrigin,
  type ElsewhereList,
  type RoomSource,
} from "./shared-browser";
import {
  sharedContribute,
  sharedMove,
  sharedRemove,
  roomSession,
  type SharedCrate,
} from "./sharing";

type Choice = "add" | "share" | "remove" | "cancel";

function confirmChange(title: string, text: string, remove = false) {
  return new Promise<Choice>((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    function finish(choice: Choice) {
      root.unmount();
      host.remove();
      resolve(choice);
    }
    root.render(
      <Pop title={title} close={() => finish("cancel")}>
        <div className="duplicateTracks">
          <p>{text}</p>
          <div className="line">
            <button
              type="button"
              data-id="cancel-room-edit"
              ref={(node) => {
                if (node) node.autofocus = true;
              }}
              onClick={() => finish("cancel")}
            >
              Cancel
            </button>
            {remove ? (
              <button
                type="button"
                data-id="confirm-remove-rows"
                onClick={() => finish("remove")}
              >
                Remove
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-id="room-add-only"
                  onClick={() => finish("add")}
                >
                  Use owner’s copies only
                </button>
                <button
                  type="button"
                  className="primary"
                  data-id="room-add-share"
                  onClick={() => finish("share")}
                >
                  Add &amp; share playback
                </button>
              </>
            )}
          </div>
        </div>
      </Pop>,
    );
  });
}

import { sourceAccess } from "./playable-sources";
const local = (t: Song) => sourceAccess(t).canShare;
const ownedBy = (t: Song, owner: string) =>
  t.supplier === undefined && sharedOrigin(t)?.owner === owner;
export function canContribute(crate: ElsewhereList, rows: Song[]) {
  return (
    crate.contribute &&
    rows.length > 0 &&
    (rows.every(local) || rows.every((t) => ownedBy(t, crate.owner)))
  );
}

export async function contribute(crate: ElsewhereList, rows: Song[]) {
  if (!canContribute(crate, rows))
    throw Error(
      "Choose unlocked tracks on this computer or tracks shared by the playlist owner.",
    );
  const session = roomSession();
  const own = rows.every(local);
  const choice = own
    ? await confirmChange(
        `Add to “${crate.title}”?`,
        `Sharing playback lets DJs here play and preview ${rows.length === 1 ? "this track" : "these tracks"} until you leave or stop sharing. ${crate.name} keeps the playlist entries. This does not allow downloads.`,
      )
    : "add";
  if (choice === "cancel") return;
  const ids = [];
  for (const t of rows) ids.push(own ? await exactId(t.id) : t.id);
  if (session !== roomSession()) throw Error("That room has ended.");
  await sharedContribute(
    { owner: crate.owner as Role, key: crate.key, version: crate.version ?? 0 },
    ids,
    choice === "share",
  );
}

async function remove(crate: SharedCrate, songs: Song[]) {
  const session = roomSession();
  const label =
    songs.length === 1 ? `“${songs[0].title}”` : `${songs.length} tracks`;
  const choice = await confirmChange(
    "Remove from shared playlist?",
    `${label} will be removed from “${crate.title}” for everyone. The files will stay in their libraries.`,
    true,
  );
  if (choice === "remove" && session === roomSession())
    await sharedRemove(crate, songs);
}

export function SharedRowActions({
  crate,
  song,
  bulk,
  close,
}: {
  crate: RoomSource;
  song: Song;
  bulk?: Song[];
  close: () => void;
}) {
  if (!crate.loaded || !crate.organize || !song.room_row) return null;
  const index = crate.tracks.findIndex((t) => t.room_row === song.room_row);
  if (index < 0) return null;
  const move = (offset: number) => {
    close();
    void sharedMove(
      crate,
      song,
      crate.tracks[index + offset],
      offset > 0,
    ).catch(complain);
  };
  return (
    <>
      {!bulk && (
        <>
          <button className="bare" disabled={!index} onClick={() => move(-1)}>
            Move up
          </button>
          <button
            className="bare"
            disabled={index + 1 === crate.tracks.length}
            onClick={() => move(1)}
          >
            Move down
          </button>
        </>
      )}
      <button
        className="bare"
        data-id="remove-shared-rows"
        onClick={() => {
          close();
          void remove(crate, bulk ?? [song]).catch(complain);
        }}
      >
        Remove from shared playlist…
      </button>
    </>
  );
}
