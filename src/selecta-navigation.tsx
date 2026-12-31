import { Empty } from "./empty";
import { SignOut } from "./sign-out";
import { useMemo } from "react";
import type { Library } from "./api";
import { Icon } from "./icons";
import type { Status } from "./selecta-account";
import type { Group, Groups, Kind, Page, Person } from "./selecta-data";

export type Tab = Kind | "friends" | "vault";
type Actions = {
  kind?: Tab;
  busy: boolean;
  browse: (tab: Kind, more?: boolean, group?: Group, friend?: Person) => void;
  showPanel: (tab: "vault" | "friends") => void;
};
type Tabs = Actions & {
  state: Status;
  disconnect: () => void;
  syncAction: string;
  changeSync: () => void;
};

export function AccountTabs({
  state,
  kind,
  browse,
  showPanel,
  disconnect,
  busy,
  syncAction,
  changeSync,
}: Tabs) {
  return (
    <>
      <div className="joined">
        <button
          data-id="selecta-owned"
          aria-pressed={kind === "owned"}
          disabled={busy}
          onClick={() => browse("owned")}
        >
          <Icon name="playlist" />
          Cloud playlists
        </button>
        <button
          data-id="selecta-shared"
          aria-pressed={kind === "shared"}
          disabled={busy}
          onClick={() => browse("shared")}
        >
          <Icon name="people" />
          Shared
        </button>
        <button
          data-id="selecta-groups"
          aria-pressed={kind === "groups"}
          disabled={busy}
          onClick={() => browse("groups")}
        >
          <Icon name="library" /> Groups
        </button>
        {!state.lab && (
          <button
            data-id="selecta-friends"
            aria-pressed={kind === "friends"}
            disabled={busy}
            onClick={() => showPanel("friends")}
          >
            <Icon name="people" /> Friends
          </button>
        )}
        {!state.lab && (
          <button
            data-id="selecta-vault"
            aria-pressed={kind === "vault"}
            disabled={busy}
            onClick={() => showPanel("vault")}
          >
            <Icon name="cloud" /> Vault
          </button>
        )}
      </div>
      <span className="grow" />
      {state.lab ? (
        <small>Test library · Offline</small>
      ) : (
        <>
          {state.name && <small>{state.name}</small>}
          <button
            className="primary"
            data-id="selecta-sync"
            onClick={changeSync}
          >
            <Icon name="reset" /> {syncAction}
          </button>
        </>
      )}
      <SignOut
        id="selecta-disconnect"
        name={state.name ?? undefined}
        disabled={busy}
        signOut={disconnect}
      />
    </>
  );
}

type Navigation = Actions & {
  groups?: Groups;
  catalog: Library["catalog"];
  openPlaylist: (key: string) => void;
  group?: Group;
  page?: Page;
  friend?: Person;
  selected?: string;
  filter: string;
  search: (filter: string) => void;
  /** Reading the pages the search has not seen yet. */
  searching: boolean;
  open: (id: string) => void;
  back: () => void;
};
export function PlaylistNav(props: Navigation) {
  const {
    kind,
    groups,
    group,
    friend,
    page,
    busy,
    browse,
    selected,
    showPanel,
    back,
  } = props;
  if (kind === "groups" && groups && !groups.rows.length) return null;
  if (kind === "groups" && groups && !selected)
    return (
      <>
        <div className="selLists">
          <div className="selPages" aria-label="Groups">
            {groups.rows.map((g, i) => (
              <button
                className="bare"
                key={g.id}
                disabled={busy}
                aria-pressed={group?.id === g.id}
                data-id={"selecta-group-" + i}
                onClick={() => browse("groups", false, g)}
              >
                <Icon name="people" size={15} />
                <span>{g.name}</span>
                {g.closed && <small>Closed</small>}
              </button>
            ))}
            {groups.cursor && (
              <button disabled={busy} onClick={() => browse("groups", true)}>
                Load more
              </button>
            )}
          </div>
        </div>
        {page && (
          <div className="selReview">
            <h3>{group?.name}</h3>
            <PlaylistRows {...props} page={page} />
          </div>
        )}
      </>
    );
  if (!page) return null;
  return (
    <div className="selLists">
      {group && (
        <button
          className="bare selLast"
          disabled={busy}
          onClick={back}
          data-id="selecta-group-back"
        >
          <Icon name="arrow" reverse size={14} />
          <span>{group.name}</span>
        </button>
      )}
      {friend && (
        <button
          className="bare selLast"
          disabled={busy}
          onClick={() => showPanel("friends")}
        >
          <span>
            <small>‹ Friends</small>
            <b>Shared by {friend.name}</b>
          </span>
        </button>
      )}
      <PlaylistRows {...props} page={page} />
    </div>
  );
}
function PlaylistRows({
  catalog,
  openPlaylist,
  page,
  friend,
  selected,
  filter,
  search,
  searching,
  browse,
  open,
  busy,
  kind,
  group,
}: Navigation & { page: Page }) {
  const linked = useMemo(() => {
    const bySource = new Map<string, string>();
    for (const list of catalog?.playlists ?? []) {
      const source = catalog?.selecta_links?.[list.key]?.source;
      if (source && !bySource.has(source)) bySource.set(source, list.key);
    }
    return bySource;
  }, [catalog?.playlists, catalog?.selecta_links]);
  const listed = page.rows.filter((row) => !friend || row.owner === friend.id);
  const visible = listed.filter((row) =>
    row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <>
      {(listed.length > 0 || page.cursor) && (
        <input
          type="search"
          aria-label="Search playlists"
          data-id="selecta-search"
          value={filter}
          onChange={(e) => search(e.target.value)}
          placeholder="Search playlists"
        />
      )}
      <div className="selPages">
        {visible.map((item, i) => {
          const key = linked.get(item.id);
          return (
            <div className="cloudPlaylist" key={item.id}>
              <button
                className="bare"
                data-id={"selecta-open-" + i}
                aria-pressed={selected === item.id}
                disabled={busy}
                onClick={() => open(item.id)}
              >
                <Icon name="playlist" size={15} />
                <span>{item.name}</span>
                <small>
                  {item.itemCount}
                  {!selected && (item.itemCount === 1 ? " track" : " tracks")}
                </small>
              </button>
              {key && !selected && (
                <button
                  className="bare cloudOpenLocal"
                  data-id={"cloud-show-" + i}
                  disabled={busy}
                  onClick={() => openPlaylist(key)}
                  aria-label={"Show " + item.name + " in library"}
                  data-hint="Show in library"
                >
                  <Icon name="library" size={14} />
                  <span>Show in library</span>
                </button>
              )}
            </div>
          );
        })}
        {searching ? (
          <p role="status">Searching…</p>
        ) : (
          !visible.length &&
          !(filter.trim() && page.cursor) &&
          (listed.length ? (
            <Empty icon="search" name="No matches">
              <button onClick={() => search("")}>Clear search</button>
            </Empty>
          ) : (
            <Empty
              icon="playlist"
              name={
                kind === "shared" ? "No shared playlists" : "No playlists yet"
              }
            />
          ))
        )}
        {!searching &&
          page.cursor &&
          kind &&
          kind !== "vault" &&
          kind !== "friends" && (
            <button
              className="bare selMore"
              data-id="selecta-more"
              onClick={() => browse(kind, true, group, friend)}
              disabled={busy}
            >
              Load more
            </button>
          )}
      </div>
    </>
  );
}
