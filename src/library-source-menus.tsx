import { UnlockOption, UnlockTracks } from "./playlist-locks";
import { openSharing } from "./sharing";
import { queueKey } from "./smart-load";
import type { ReactNode } from "react";
import { songMap, send, complain } from "./api";
import { browserMusic } from "./browser-music";
import { newPlaylist } from "./track-drag";
import { SourceMenu } from "./source-row";
import { openCloudPlaylists } from "./selecta-account";
import { selectedEpoch } from "./rekordbox";
import { Icon } from "./icons";
import { type EditList, Flyout } from "./library-menus";
import type { SourceTreeModel } from "./library-source-tree";
import { moveTo } from "./library-source-rows";

type PlaylistMenu = NonNullable<SourceTreeModel["menu"]>;

function editPlaylist(
  tree: SourceTreeModel,
  menu: PlaylistMenu,
  change: (action: EditList["action"]) => void,
) {
  const {
    personal,
    groupOf,
    sameName,
    groups,
    menuAt,
    source,
    select,
    reorderPlaylist,
  } = tree;
  const current = personal.find((l) => l.key === menu.list.key);
  const neighbors = current
    ? personal.filter((l) => groupOf(l) === groupOf(current))
    : [];
  const menuIndex = current ? neighbors.indexOf(current) : -1;
  const mergeWith =
    current && current.key !== queueKey && !browserMusic.selectaFiles
      ? sameName(current).filter((l) => l !== current)
      : [];

  return (
    <>
      {current &&
        current.key !== queueKey &&
        groups.length > 0 &&
        !browserMusic.selectaFiles && (
          <label className="playlistFolder">
            Folder
            <select
              data-id="playlist-folder"
              value={groupOf(current)}
              onChange={(e) => {
                void moveTo(current.key, e.target.value).catch(complain);
                menuAt(undefined);
              }}
            >
              <option value="">No folder</option>
              {groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        )}
      {mergeWith.map((other) => (
        <button
          key={other.key}
          className="bare"
          data-id="merge-list"
          onClick={() => {
            menuAt(undefined);
            void send("playlist", {
              action: "merge",
              key: menu.list.key,
              from: other.key,
            })
              .then(() => {
                if (source === other.key) select(menu.list.key);
              })
              .catch(complain);
          }}
        >
          Merge
          {mergeWith.length > 1 && " · " + (other.from || "This computer")}
        </button>
      ))}
      {[-1, 1].map((step) => {
        const neighbor = neighbors[menuIndex + step];
        return (
          <button
            key={step}
            className="bare"
            disabled={menuIndex < 0 || !neighbor}
            onClick={() => {
              void reorderPlaylist(menu.list.key, neighbor, step > 0).catch(
                complain,
              );
              menuAt(undefined);
            }}
          >
            {step < 0 ? "Move up" : "Move down"}
          </button>
        );
      })}
      <button className="bare" onClick={() => change("rename")}>
        Rename…
      </button>
      <button className="bare bad" onClick={() => change("delete")}>
        Delete playlist…
      </button>
    </>
  );
}

function playlistSharing(
  { lib, menuAt, openBeatport, keepInVault, setUnlock }: SourceTreeModel,
  menu: PlaylistMenu,
) {
  const isPrivate = () => lib.catalog?.private_lists?.includes(menu.list.key);
  const privateList = isPrivate();
  return (
    <>
      {!browserMusic.selectaFiles && !privateList && (
        <button
          className="bare"
          data-id="share-list"
          onClick={() => {
            menuAt(undefined);
            openSharing(menu.list.key);
          }}
        >
          <Icon name="people" size={14} />
          Share…
        </button>
      )}
      {keepInVault && menu.list.key !== queueKey && !privateList && (
        <button
          className="bare"
          data-id="keep-list"
          disabled={!menu.list.ids.length}
          onClick={() => {
            menuAt(undefined);
            keepInVault({
              name: menu.list.name,
              ids: menu.list.ids,
              lists: [menu.list.key],
            });
          }}
        >
          <Icon name="cloud" size={14} />
          Keep in my vault…
        </button>
      )}
      {keepInVault && lib.catalog?.selecta_links?.[menu.list.key] && (
        <button
          className="bare"
          data-id="review-cloud-playlist"
          onClick={() => {
            menuAt(undefined);
            openCloudPlaylists(menu.list.key);
          }}
        >
          <Icon name="cloud" size={14} />
          Review cloud playlist…
        </button>
      )}
      {openBeatport &&
        menu.list.ids.some((k) => songMap(lib.songs).get(k)?.beatport) && (
          <button
            type="button"
            className="bare"
            data-id="bp-inspect-list"
            onClick={() => {
              openBeatport({ playlist: menu.list.key });
              menuAt(undefined);
            }}
          >
            <Icon name="disc" size={14} />
            Beatport tracks…
          </button>
        )}
      {!browserMusic.selectaFiles && (
        <button
          className="bare"
          data-id="private-list"
          data-hint={
            privateList
              ? "Remove this playlist’s protection. Separate track and playlist locks stay in place."
              : "Protect this playlist, its tracks and exact audio copies throughout the library, including tracks added later."
          }
          onClick={() => {
            const locked = isPrivate();
            send("privacy", { key: menu.list.key, private: !locked })
              .then(() => {
                menuAt(undefined);
                complain(
                  locked
                    ? "Playlist unlocked. Other locks stay in place."
                    : "Playlist, tracks and exact copies protected. Audio already shared stays in the room.",
                );
              })
              .catch(complain);
          }}
        >
          <Icon name={privateList ? "unlock" : "lock"} />
          {privateList ? "Remove playlist lock" : "Keep playlist private"}
        </button>
      )}
      {!privateList && (
        <UnlockOption
          lib={lib}
          list={menu.list}
          open={(job) => {
            menuAt(undefined);
            setUnlock(job);
          }}
        />
      )}
    </>
  );
}

function playlistOptions(tree: SourceTreeModel, menu: PlaylistMenu) {
  const { edit, lib, menuAt, setExportList } = tree;
  function change(action: EditList["action"]) {
    edit({
      action,
      list: menu.list,
      epoch:
        action === "duplicate" ? selectedEpoch(lib, menu.list.key) : undefined,
    });
    menuAt(undefined);
  }

  return (
    <Flyout
      at={menu.at}
      label="Playlist options"
      close={() => menuAt(undefined)}
    >
      <div className="trackOptions">
        <strong>{menu.list.name}</strong>
        {!!menu.list.ids.length && (
          <button
            className="bare"
            data-id="recommend-for-list"
            onClick={() => {
              menuAt(undefined);
              tree.recommendFor(menu.list.key);
            }}
          >
            <Icon name="smartSnap" size={14} /> Recommend tracks
          </button>
        )}
        {!browserMusic.selectaFiles && (
          <button
            className="bare"
            data-id="export-playlist"
            disabled={!menu.list.ids.length}
            onClick={() => {
              menuAt(undefined);
              setExportList(menu.list);
            }}
          >
            <Icon name="export" size={14} />
            Export playlist…
          </button>
        )}
        {playlistSharing(tree, menu)}
        {menu.list.key.startsWith("mine-") ? (
          editPlaylist(tree, menu, change)
        ) : (
          <button
            data-id="duplicate-list"
            className="bare"
            onClick={() => change("duplicate")}
          >
            Copy to my playlists…
          </button>
        )}
      </div>
    </Flyout>
  );
}

export function SourceMenus({
  tree,
  newFolder,
}: {
  tree: SourceTreeModel;
  newFolder: ReactNode;
}) {
  const {
    allAt,
    setAllAt,
    more,
    showMore,
    pane,
    view,
    addAt,
    showAdd,
    edit,
    showReview,
    groupMenu,
    groupAt,
    far,
    farAt,
    personal,
    menu,
  } = tree;
  return (
    <>
      {allAt && (
        <Flyout
          at={allAt}
          label="Library options"
          close={() => setAllAt(undefined)}
        >
          <div className="trackOptions">
            <strong>All tracks</strong>
            <button
              className="bare"
              data-id="share-library"
              onClick={() => {
                setAllAt(undefined);
                openSharing("all");
              }}
            >
              <Icon name="people" size={14} />
              Share…
            </button>
          </div>
        </Flyout>
      )}
      {more && (
        <Flyout
          at={more.at}
          label="More playlist sources"
          close={() => showMore(undefined)}
        >
          <SourceMenu
            pane={pane}
            sources={more.sources}
            choose={(key) => {
              showMore(undefined);
              view.chooseSource(key);
            }}
          />
        </Flyout>
      )}
      {addAt && (
        <Flyout
          at={addAt}
          label="Add playlist"
          close={() => showAdd(undefined)}
        >
          <div className="trackOptions">
            <button
              className="bare"
              data-id="new-list"
              onClick={() => {
                showAdd(undefined);
                edit({ action: "create" });
              }}
            >
              <Icon name="plus" size={14} />
              New playlist…
            </button>
            {newFolder}
            {tree.keepInVault && (
              <button
                className="bare"
                data-id="cloud-playlists"
                onClick={() => {
                  showAdd(undefined);
                  openCloudPlaylists();
                }}
              >
                <Icon name="cloud" size={14} />
                Cloud playlists…
              </button>
            )}
            <button
              className="bare"
              data-id="import-list"
              onClick={() => {
                showAdd(undefined);
                showReview("source");
              }}
            >
              <Icon name="update" size={14} />
              Import playlist…
            </button>
          </div>
        </Flyout>
      )}
      {groupMenu && (
        <Flyout
          at={groupMenu.at}
          label="Folder options"
          close={() => groupAt(undefined)}
        >
          <div className="trackOptions">
            <strong>{groupMenu.group.name}</strong>
            <button
              className="bare"
              data-id="rename-folder"
              onClick={() => {
                edit({ action: "folder_name", group: groupMenu.group });
                groupAt(undefined);
              }}
            >
              Rename…
            </button>
            <button
              className="bare bad"
              data-id="delete-folder"
              onClick={() => {
                edit({ action: "folder_delete", group: groupMenu.group });
                groupAt(undefined);
              }}
            >
              Delete folder…
            </button>
          </div>
        </Flyout>
      )}
      {far && (
        <Flyout
          at={far.at}
          label="Playlist options"
          close={() => farAt(undefined)}
        >
          <div className="trackOptions">
            <strong>{far.crate.title}</strong>
            <button
              className="bare"
              data-id="copy-list"
              onClick={() => {
                farAt(undefined);
                void newPlaylist(personal, {
                  songs: [],
                  crate: far.crate,
                }).catch(complain);
              }}
            >
              <Icon name="plus" size={14} />
              Copy to My playlists
            </button>
          </div>
        </Flyout>
      )}
      {menu && playlistOptions(tree, menu)}
      {tree.unlock && (
        <UnlockTracks
          job={tree.unlock}
          lib={tree.lib}
          close={() => tree.setUnlock(undefined)}
        />
      )}
    </>
  );
}
