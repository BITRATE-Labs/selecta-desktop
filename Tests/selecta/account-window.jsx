// Only the isolated account-window test bundles this fixture.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Selecta } from "../../src/selecta";
import { PlaylistSharing } from "../../src/playlist-sharing";
import { TrackOptions, SourceTree } from "../../src/library-parts";
import { openSharedBy, useSelectaAccount } from "../../src/selecta-account";
import { song, library } from "./account-desk.mjs";
import "../../src/style.css";
import "../../src/caption.css";

const list = library.catalog.playlists[0];
const nothing = () => {};
function App() {
  const [show, open] = useState(false);
  const [menu, track] = useState(false);
  const [enabled, enable] = useState(false);
  const [sharing, share] = useState(false);
  useSelectaAccount(() => open(true), enabled);
  return (
    <>
      <button data-id="enable-account" onClick={() => enable(true)}>
        Enable account tools
      </button>
      <button data-id="track" onClick={() => track(true)}>
        Track menu
      </button>
      <button
        data-id="example-share"
        onClick={() => {
          library.catalog.playlists.push({
            key: "mine-new",
            name: "My playlist",
            ids: [],
            rows: [],
            folder: [],
          });
          share(true);
        }}
      >
        Share empty playlist
      </button>
      <button
        data-id="friend-playlists"
        onClick={() =>
          openSharedBy({ id: "demo-friend", name: "Friend example" })
        }
      >
        Playlists of a friend
      </button>
      {sharing && <PlaylistSharing scope="mine-new" />}
      <SourceTree
        id="sources-1"
        hidden={false}
        room={new Map()}
        byList={new Map([[list.key, list]])}
        walk={null}
        lib={library}
        practice={[]}
        folders={[]}
        folds={{ saved: {}, calm: false, save: nothing }}
        source={list.key}
        select={nothing}
        edit={nothing}
        xml={nothing}
      />
      {menu && (
        <TrackOptions
          song={song}
          lib={library}
          source="all"
          at={{ x: 40, y: 120 }}
          close={() => track(false)}
          can={[true, true, false, false]}
          rename={nothing}
          put={nothing}
        />
      )}
      {show && (
        <Selecta
          catalog={library.catalog}
          openPlaylist={(key) => {
            globalThis.proof.openedPlaylist = key;
            open(false);
          }}
          close={() => open(false)}
          reload={nothing}
          recording={() => null}
        />
      )}
    </>
  );
}
createRoot(globalThis.document.querySelector("main")).render(<App />);
