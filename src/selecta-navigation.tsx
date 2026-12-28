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
  running: boolean;
  changeSync: () => void;
};

export function AccountTabs({
  state,
  kind,
  browse,
  showPanel,
  disconnect,
  busy,
  running,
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
            <Icon name="reset" /> {running ? "Stop" : "Sync"}
          </button>
        </>
      )}
      <button
        className="bare"
        disabled={busy}
        data-id="selecta-disconnect"
        onClick={disconnect}
      >
        Sign out
      </button>
    </>
  );
}

type Navigation = Actions & {
  groups?: Groups;
  group?: Group;
  page?: Page;
  friend?: Person;
  selected?: string;
  filter: string;
  search: (filter: string) => void;
  open: (id: string) => void;
  back: () => void;
};
export function PlaylistNav(props: Navigation) {
  const { kind, groups, group, friend, page, busy, browse, showPanel, back } =
    props;
  return (
    <>
      {kind === "groups" && !group && groups && (
        <>
          <div className="selPages">
            {groups.rows.map((g, i) => (
              <button
                className="bare"
                key={g.id}
                disabled={busy}
                data-id={"selecta-group-" + i}
                onClick={() => browse("groups", false, g)}
              >
                <span>{g.name}</span>
                <small>{g.closed ? "Closed" : "›"}</small>
              </button>
            ))}
            {!groups.rows.length && <p>No Groups</p>}
            {groups.cursor && (
              <button disabled={busy} onClick={() => browse("groups", true)}>
                Load more
              </button>
            )}
          </div>
        </>
      )}
      {group && (
        <button className="bare selLast" disabled={busy} onClick={back}>
          <span>
            <small>‹ All Groups</small>
            <b>{group.name}</b>
          </span>
        </button>
      )}
      {friend && page && (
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
      {page && <PlaylistRows {...props} page={page} />}
    </>
  );
}
function PlaylistRows({
  page,
  friend,
  selected,
  filter,
  search,
  browse,
  open,
  busy,
  kind,
  group,
}: Navigation & { page: Page }) {
  const listed = page.rows.filter((row) => !friend || row.owner === friend.id);
  const visible = listed.filter((row) =>
    row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <>
      <input
        type="search"
        aria-label="Filter loaded playlists"
        data-id="selecta-search"
        value={filter}
        onChange={(e) => search(e.target.value)}
        placeholder="Filter playlists"
      />
      <div className="selPages">
        {visible?.map((item, i) => (
          <button
            className="bare"
            data-id={"selecta-open-" + i}
            aria-pressed={selected === item.id}
            key={item.id}
            disabled={busy}
            onClick={() => open(item.id)}
          >
            <span>{item.name}</span>
            <small>{item.itemCount}</small>
          </button>
        ))}
        {!visible?.length && (
          <p>{listed?.length ? "No matches" : "No playlists"}</p>
        )}
        {page.cursor && kind && kind !== "vault" && kind !== "friends" && (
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
