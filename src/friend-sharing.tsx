import { useEffect, useState } from "react";
import { playerArgs } from "./friend-vault";
import { Empty } from "./empty";
import {
  changeAccess,
  offeredTrack,
  refreshFriends,
  useFriendVault,
} from "./friend-client";
import type {
  Access,
  AccessChange,
  Friend,
  FriendClient,
  FriendPage,
  Friends,
} from "./friend-vault";
import "./friend-sharing.css";

type Navigation = { back: () => void; close: () => void };
const options = {
  off: "Off",
  matches: "In their playlists",
  browse: "Whole list",
} as const;
function Permission({
  friend,
  value,
  change,
  busy,
}: {
  friend?: Friend;
  value: Friends;
  change: (v: AccessChange) => void;
  busy: boolean;
}) {
  const selected = friend ? friend.override : value.all;
  return (
    <span
      className="sharingChoice"
      role="group"
      aria-label={friend ? "Access for " + friend.displayName : "All friends"}
    >
      {friend && (
        <button
          type="button"
          aria-pressed={selected === null}
          disabled={busy}
          onClick={() => change({ memberId: friend.memberId, mode: null })}
        >
          Default
        </button>
      )}
      {(Object.keys(options) as Access[]).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={selected === mode}
          disabled={busy}
          onClick={() =>
            change(friend ? { memberId: friend.memberId, mode } : { all: mode })
          }
        >
          {options[mode]}
        </button>
      ))}
    </span>
  );
}
function Borrow({
  friend,
  client,
  formats,
  back,
  close,
}: {
  friend: Friend;
  client: FriendClient;
  formats?: string[];
} & Navigation) {
  const [search, type] = useState("");
  const [pages, go] = useState<(string | null)[]>([null]);
  const [page, show] = useState<FriendPage>();
  const [error, fail] = useState(false);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(
      () => {
        void client
          .request<FriendPage>("list", {
            ownerId: friend.memberId,
            cursor: pages.at(-1),
            search: search.trim(),
            ...playerArgs(client, formats),
          })
          .then(
            (data) => {
              if (active) show(data);
            },
            () => {
              if (active) fail(true);
            },
          );
      },
      search ? 200 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, formats, friend.memberId, pages, search]);
  function select(page: (string | null)[]) {
    go(page);
    show(undefined);
    fail(false);
  }
  return (
    <section className="vaultSharing" aria-label="Friend’s tracks">
      <div className="sharingRow">
        <button type="button" onClick={back}>
          Back
        </button>
        <strong>{friend.displayName} · Vault</strong>
        <input
          type="search"
          maxLength={160}
          aria-label="Search shared tracks"
          placeholder="Artist or track"
          value={search}
          onChange={(e) => {
            type(e.target.value);
            select([null]);
          }}
        />
      </div>
      <section className="sharingList">
        {error ? (
          <Empty state="failed" name="This list is unavailable" />
        ) : !page ? (
          <Empty state="busy" name="Loading tracks…" />
        ) : !page.tracks.length ? (
          <Empty icon="song" name="No tracks" />
        ) : (
          page.tracks.map((track) => (
            <div className="sharingRow" key={track.copyId}>
              <span>
                <strong>{track.title}</strong>
                <small>{track.artist}</small>
              </span>
              <button
                type="button"
                aria-label={"Load " + track.title}
                onClick={() => {
                  const detail = offeredTrack(friend, track);
                  close();
                  window.dispatchEvent(
                    new CustomEvent("place-friend-track", { detail }),
                  );
                }}
              >
                Load…
              </button>
            </div>
          ))
        )}
      </section>
      <div className="sharingRow">
        <button
          type="button"
          disabled={pages.length < 2}
          onClick={() => select(pages.slice(0, -1))}
        >
          Previous
        </button>
        {error ? (
          <button type="button" onClick={() => select([...pages])}>
            Try again
          </button>
        ) : (
          <span>Page {pages.length}</span>
        )}
        <button
          type="button"
          disabled={!page?.cursor}
          onClick={() => page?.cursor && select([...pages, page.cursor])}
        >
          Next
        </button>
      </div>
    </section>
  );
}
export function FriendSharing({ back, close }: Navigation) {
  const { session, value, problem } = useFriendVault();
  const [saving, save] = useState(false);
  const [error, fail] = useState(false);
  const [selected, view] = useState<string>();
  const [filter, search] = useState("");
  const [stop, confirm] = useState(false);
  useEffect(() => {
    void refreshFriends();
  }, []);
  async function change(change: AccessChange) {
    if (!session?.edit || !value || saving) return;
    save(true);
    fail(false);
    confirm(false);
    try {
      await changeAccess(change);
    } catch {
      fail(true);
    } finally {
      save(false);
    }
  }
  const friend = value?.friends.find(
    (person) => person.memberId === selected && person.incoming === "browse",
  );
  if (friend && session)
    return (
      <Borrow
        friend={friend}
        client={session.client}
        formats={value?.formats}
        close={close}
        back={() => view(undefined)}
      />
    );
  const visible = value?.friends.filter((person) =>
    person.displayName.toLowerCase().includes(filter.toLowerCase().trim()),
  );
  const locked = saving || !session?.edit;
  return (
    <section className="vaultSharing" aria-label="Vault access">
      <div className="sharingRow">
        <button type="button" disabled={saving} onClick={back}>
          Back
        </button>
        <strong>Vault access</strong>
        {session && (
          <button
            type="button"
            className="bare"
            disabled={saving}
            onClick={() => {
              fail(false);
              void refreshFriends();
            }}
          >
            Refresh
          </button>
        )}
      </div>
      {!session ? (
        <Empty icon="lock" name="No access to friends and Vault" />
      ) : !value ? (
        <Empty
          state={problem ? "failed" : "busy"}
          name={problem ? "Couldn’t check sharing" : "Checking access…"}
        />
      ) : (
        <>
          <div className="sharingRow">
            <strong>All friends</strong>
            <Permission value={value} change={change} busy={locked} />
          </div>
          <div className="sharingRow">
            <p role="status">
              {problem ? "Couldn’t reach Selecta. Trying again…" : ""}
            </p>
            {value.enabled && session.edit && !stop && (
              <button
                type="button"
                className="bare"
                disabled={saving}
                onClick={() => confirm(true)}
              >
                Stop sharing…
              </button>
            )}
            {stop && value.enabled && (
              <>
                <strong>
                  Turn off all access and clear individual choices?
                </strong>
                <button type="button" onClick={() => confirm(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void change({ stop: true })}
                >
                  Stop sharing
                </button>
              </>
            )}
          </div>
          {!session.edit && <p>Sign in again to change access.</p>}
          {error && (
            <p role="alert">
              Couldn’t save that change. Check the current settings and try
              again.
            </p>
          )}
          <div className="sharingRow">
            <strong>Individual access</strong>
            {!!value.friends.length && (
              <input
                type="search"
                placeholder="Find a friend"
                aria-label="Find a friend"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            )}
          </div>
          <section className="sharingList">
            {!visible?.length && (
              <Empty
                icon="people"
                name={value.friends.length ? "No matches" : "No friends yet"}
              />
            )}
            {visible?.map((f) => (
              <div key={f.memberId} className="sharingRow">
                <span>
                  <strong>{f.displayName}</strong>
                  <small>
                    {f.override === null ? "Default · " : ""}
                    {options[f.mode]}
                  </small>
                </span>
                {f.incoming === "browse" ? (
                  <button
                    className="bare"
                    type="button"
                    onClick={() => view(f.memberId)}
                  >
                    Browse their Vault
                  </button>
                ) : (
                  f.incoming === "matches" && <small>Shared with you</small>
                )}
                <Permission
                  friend={f}
                  value={value}
                  change={change}
                  busy={locked}
                />
              </div>
            ))}
          </section>
        </>
      )}
    </section>
  );
}
