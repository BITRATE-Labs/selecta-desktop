import { useEffect, useState } from "react";
import {
  appliedAccess,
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
  matches: "Matches only",
  browse: "Browse and play",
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
  back,
  close,
}: { friend: Friend; client: FriendClient } & Navigation) {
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
  }, [client, friend.memberId, pages, search]);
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
      <p>
        Choose a deck to play a track in this solo session. It won’t be saved to
        your library.
      </p>
      <section className="sharingList">
        {error ? (
          <p role="alert">
            This list is unavailable. Check your friend’s access and try again.
          </p>
        ) : !page ? (
          <p role="status">Checking tracks…</p>
        ) : !page.tracks.length ? (
          <p role="status">No tracks on this page.</p>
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
function coverage(value: Friends, desktop: boolean) {
  const seen = value.index;
  if (!value.enabled) return "Sharing is off.";
  if (seen?.active)
    return seen.available.toLocaleString() + " tracks available to friends.";
  if (!desktop || (seen && !seen.here))
    return "Open Selecta on your desktop to check which tracks can be shared.";
  return "Tracks will be available after Selecta checks your library.";
}
export function FriendSharing({ back, close }: Navigation) {
  const { session, value, busy, paused, problem } = useFriendVault();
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
      const next = await session.client.request<Friends>("set", {
        expectedRevision: value.revision,
        change,
      });
      appliedAccess(session.client, next);
    } catch {
      fail(true);
      await refreshFriends();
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
        <p>Sign in with access to friends and Vault to manage sharing.</p>
      ) : !value ? (
        <p role="status">
          {problem
            ? "Couldn’t check sharing. Refresh to try again."
            : "Checking access…"}
        </p>
      ) : (
        <>
          <p>
            Matches only lets friends play a track when they know its artist and
            title or exact file. Browse and play also shows them your track
            list. Downloads stay separate.
          </p>
          <div className="sharingRow">
            <span>
              <strong>All friends</strong>
              <small>Default for current and new friends</small>
            </span>
            <Permission value={value} change={change} busy={locked} />
          </div>
          {value.enabled && (
            <p>
              Your desktop checks synced tracks before sharing them. Private
              tracks and private playlists stay hidden.
            </p>
          )}
          <div className="sharingRow">
            <p role="status">
              {problem
                ? "Couldn’t check shared tracks. Refresh to try again."
                : paused && value.enabled
                  ? "Sync is paused. New locks still restrict access."
                  : busy || coverage(value, !!session.read)}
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
          {!session.edit && (
            <p>
              Sign in with permission to edit friends and Vault to change
              access.
            </p>
          )}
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
              <p>
                {value.friends.length
                  ? "No friends found."
                  : "Add a friend to choose their access."}
              </p>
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
                  f.incoming === "matches" && (
                    <small>Matches shared with you</small>
                  )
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
