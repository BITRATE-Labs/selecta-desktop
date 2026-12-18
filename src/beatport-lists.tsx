import { useMemo, useState } from "react";
import { songMap, type Library } from "./api";
import { localBeatportLists, type Sync } from "./beatport";
import { AccountSync, type Work } from "./beatport-account";
import { Icon } from "./icons";

export function BeatportLists({
  lib,
  busy,
  signed,
  configured,
  open,
  account,
  sync,
  work,
  update,
}: {
  lib: Library;
  busy: boolean;
  signed: boolean;
  configured: boolean;
  open: (key: string) => void;
  account: () => void;
  sync?: Sync;
  work: Work;
  update: () => Promise<void>;
}) {
  const [text, search] = useState("");
  const [need, filter] = useState(false);
  const [limit, show] = useState(48);
  const lists = useMemo(
    () => localBeatportLists(lib, songMap(lib.songs)),
    [lib],
  );
  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    return lists.filter(
      (l) =>
        (!need || l.ready < l.entries) &&
        (!q || (l.name + " " + l.path).toLowerCase().includes(q)),
    );
  }, [text, need, lists]);
  return (
    <>
      <div className="bpFilter">
        <label>
          <Icon name="search" size={15} />
          <input
            type="search"
            placeholder="Playlist or folder"
            aria-label="Find a local Beatport playlist"
            data-id="bp-find-list"
            value={text}
            onChange={(e) => {
              search(e.currentTarget.value);
              show(48);
            }}
          />
        </label>
        <button
          className="bare"
          aria-pressed={need}
          data-id="bp-lists-missing"
          onClick={() => {
            filter(!need);
            show(48);
          }}
        >
          Need files
        </button>
        <button data-id="bp-account-lists" onClick={account} disabled={busy}>
          <Icon name="playlist" size={15} />
          {signed
            ? "Online playlists"
            : configured
              ? "Sign in for online playlists"
              : "Connection settings"}
        </button>
      </div>
      {sync && (
        <AccountSync sync={sync} work={work} update={update} busy={busy} />
      )}
      <div className="bpLists bpSaved" key={text + "/" + need}>
        <div className="bpSavedHead">
          <h3>On this computer</h3>
          <span>Beatport entries on disk</span>
        </div>
        {matches.slice(0, limit).map((list) => {
          const complete = list.ready === list.entries && list.entries > 0;
          return (
            <button
              type="button"
              key={list.key}
              data-local-bp-list={list.key}
              className="bare"
              onClick={() => open(list.key)}
            >
              <Icon name="playlist" />
              <span className="bpListName">
                <b>{list.name}</b>
                <small>{list.note ?? list.path}</small>
                {list.warning && (
                  <small className="bpWarn">{list.warning}</small>
                )}
              </span>
              {list.entries > 0 && (
                <span className={complete ? "bpGreen" : "bpCount"}>
                  {complete && <Icon name="check" size={14} />}
                  {list.ready.toLocaleString()} of{" "}
                  {list.entries.toLocaleString()}
                </span>
              )}
              <Icon name="arrow" size={15} />
            </button>
          );
        })}
        {!matches.length && (
          <p>
            {lists.length
              ? "No playlists match these filters."
              : "Your saved Beatport playlists and local playlists with Beatport tracks will appear here."}
          </p>
        )}
        {matches.length > limit && (
          <button className="bare" onClick={() => show(limit + 48)}>
            Show more playlists
          </button>
        )}
      </div>
    </>
  );
}
