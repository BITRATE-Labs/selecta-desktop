import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { send, type Snapshot } from "./api";
import { inEmptyRoom, leaveAndRestart } from "./empty-room";
import type { MenuItem } from "./menu-actions";
import { Pop } from "./pop";
import { settingsSaved } from "./settings-store";
import { localSession } from "./update-approval";
import {
  flushProfileStorage,
  profileStorage,
  trackStorage,
} from "./profile-storage";
import { localStorage } from "./window-storage";
import "./profiles.css";

type Profile = { id: string; name: string };
type Directory = { current: string; items: Profile[] };
type Choice =
  { action: "create" | "duplicate" } | { action: "switch"; target: Profile };
const desktop = "__TAURI_INTERNALS__" in window;

function choices(book: Directory, pick: (choice: Choice) => void): MenuItem[] {
  return [
    {
      id: "profile-new",
      name: "New profile…",
      find: "new setup start fresh",
      run: () => pick({ action: "create" }),
    },
    {
      id: "profile-copy",
      name: "Duplicate current profile…",
      find: "copy current settings setup",
      run: () => pick({ action: "duplicate" }),
    },
    ...book.items.map((target, i) => ({
      id: "profile-open-" + target.id,
      name: target.name,
      separate: i === 0,
      selected: book.current === target.id,
      run: () => {
        if (target.id !== book.current) pick({ action: "switch", target });
      },
    })),
  ];
}

export function useProfiles(s?: Snapshot) {
  const [book, setBook] = useState<Directory>();
  const [choice, pick] = useState<Choice>();
  const [failed, fail] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const current = await send<Directory>("profiles", { action: "list" });
      if (!current?.items?.some((p) => p.id === current.current)) throw Error();
      setBook(current);
      fail(false);
    } catch {
      fail(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    if (desktop) return;
    const check = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [refresh]);
  const items = useMemo<MenuItem[]>(() => {
    if (book) return choices(book, pick);
    return [
      {
        name: failed ? "Retry loading profiles" : "Loading profiles…",
        run: () => void refresh(),
        unavailable: !failed,
      },
    ];
  }, [book, failed, refresh]);
  const close = () => pick(undefined);
  const source = book?.items.find((p) => p.id === book.current);
  return {
    items,
    dialog: source && choice && (
      <ProfileDialog
        choice={choice}
        source={source}
        s={s}
        close={close}
        refresh={refresh}
      />
    ),
  };
}

function title(choice: Choice) {
  switch (choice.action) {
    case "switch":
      return "Switch to “" + choice.target.name + "”?";
    case "create":
      return "New profile";
    case "duplicate":
      return "Duplicate profile";
  }
}

function operation(choice: Choice, name: string, playlists: boolean) {
  const { action } = choice;
  if (choice.action === "switch") return { action, id: choice.target.id };
  if (action === "create") return { action, name };
  return {
    action,
    name,
    playlists,
    storage: profileStorage(localStorage, playlists),
  };
}

function ProfileDialog({
  choice,
  source,
  s,
  close,
  refresh,
}: {
  choice: Choice;
  source: Profile;
  s?: Snapshot;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [playlists, include] = useState(false);
  const [saving, busy] = useState(false);
  const [error, fail] = useState("");
  const inFlight = useRef(false);
  const switching = choice.action === "switch";
  const copying = choice.action === "duplicate";
  const blocked = useCallback(
    (why: string) => {
      inFlight.current = false;
      busy(false);
      fail(why);
      void refresh();
    },
    [refresh],
  );

  useEffect(() => {
    const rejected = (event: Event) =>
      blocked((event as CustomEvent<string>).detail);
    window.addEventListener("profiles-blocked", rejected);
    return () => window.removeEventListener("profiles-blocked", rejected);
  }, [blocked]);

  async function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    fail("");
    busy(true);
    try {
      await settingsSaved();
      flushProfileStorage();
      const start = () =>
        send("profiles", {
          ...operation(choice, name.trim(), playlists),
          ...(desktop && { tracks: trackStorage(localStorage) }),
        });
      // Music and a recording keep their own refusal.
      if (desktop && s && inEmptyRoom(s.room) && !localSession(s))
        await leaveAndRestart(start);
      else await start();
    } catch (e) {
      blocked(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <Pop
      title={title(choice)}
      close={close}
      dismissal={saving ? "locked" : "any"}
      closeId="profile-close"
    >
      <form
        className="profileForm"
        data-agent-secret
        aria-busy={saving}
        onSubmit={(event) => {
          event.preventDefault();
          if (event.nativeEvent.isTrusted) void submit();
        }}
      >
        {!switching && (
          <>
            <p>
              {copying ? (
                <>
                  Copy settings from <strong dir="auto">{source.name}</strong>.
                </>
              ) : desktop ? (
                "Start with the welcome screen and default settings."
              ) : (
                "Start with default settings."
              )}{" "}
              Tracks, beatgrids and cues stay in sync across profiles.
            </p>
            <label className="profileName">
              Profile name
              <input
                autoFocus
                autoComplete="off"
                required
                maxLength={48}
                disabled={saving}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {copying && (
              <label className="check">
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={playlists}
                  onChange={(e) => include(e.target.checked)}
                />
                Include a copy of my playlists
              </label>
            )}
            {copying && (
              <small>
                You’ll start signed out, with no stream keys. Automatic
                streaming is off.
              </small>
            )}
          </>
        )}
        <p className="profileRestart">
          {desktop ? "Selecta will restart" : "This tab will reload"}{" "}
          {switching ? (
            <>
              and close <strong dir="auto">{source.name}</strong>.
            </>
          ) : (
            "to open the new profile."
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="profileActions">
          <button type="button" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            data-id="profile-confirm"
            className="primary"
            disabled={saving || (!switching && !name.trim())}
          >
            {saving
              ? "Switching…"
              : switching
                ? "Switch profile"
                : copying
                  ? "Duplicate and open"
                  : "Create and open"}
          </button>
        </div>
      </form>
    </Pop>
  );
}
