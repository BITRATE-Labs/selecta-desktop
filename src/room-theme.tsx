import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "./api";
import { useRoomFeed } from "./public-rooms";
import { decodeScheme, themeSwatches, type Scheme } from "./room-colors";
import { LibraryInvitation } from "./room-library";
import {
  chooseTheme,
  myScheme,
  previewTheme,
  useRoomPalette,
} from "./theme-session";
import { Pop } from "./widgets";
import "./room-theme.css";

function SchemeButton({
  scheme,
  room,
  selected,
  choose,
}: {
  scheme: Scheme;
  room: boolean;
  selected: boolean;
  choose: () => void;
}) {
  return (
    <button
      className="schemeChoice"
      aria-pressed={selected}
      data-id={room ? "theme-room" : "theme-mine"}
      onClick={choose}
    >
      <span className="schemeTitle">
        {room ? "Room" : "Mine"}
        {selected && <span aria-hidden="true">✓</span>}
      </span>
      <span className="themeSwatches" aria-hidden="true">
        {themeSwatches(scheme).map((color, i) => (
          <span style={{ backgroundColor: color }} key={i} />
        ))}
      </span>
    </button>
  );
}

function ThemePreview({
  scheme,
  close,
}: {
  scheme: Scheme;
  close: () => void;
}) {
  const [mine] = useState(myScheme);
  const [room, pick] = useState(false);
  useLayoutEffect(() => () => previewTheme(), []);
  function select(useRoom: boolean) {
    pick(useRoom);
    previewTheme(useRoom ? scheme : null);
  }
  function save() {
    chooseTheme(room ? scheme : undefined);
    close();
  }
  return (
    <Pop title="Choose a theme" close={close} closeId="theme-close">
      <div className="themePreview">
        <div className="themeOptions">
          <SchemeButton
            scheme={mine}
            room={false}
            selected={!room}
            choose={() => select(false)}
          />
          <SchemeButton
            scheme={scheme}
            room
            selected={room}
            choose={() => select(true)}
          />
        </div>
        <p>Your colors return when you leave.</p>
        <button className="primary" data-id="theme-keep" onClick={save}>
          {room ? "Use room theme" : "Keep mine"}
        </button>
      </div>
    </Pop>
  );
}

export function RoomThemeChoice() {
  const { settings, access } = useRoomFeed();
  const scheme = useMemo(
    () => decodeScheme(settings?.theme),
    [settings?.theme],
  );
  const chosen = useRoomPalette();
  if (!scheme || access === "owner") return null;
  return (
    <div className="roomThemeChoice">
      <h4>My theme</h4>
      <div className="themeOptions">
        <SchemeButton
          scheme={myScheme()}
          room={false}
          selected={!chosen}
          choose={() => chooseTheme()}
        />
        <SchemeButton
          scheme={scheme}
          room
          selected={!!chosen}
          choose={() => chooseTheme(scheme)}
        />
      </div>
    </div>
  );
}

// A palette is a snapshot, not a remote control. Don't interrupt a mix or
// reopen the invitation on a reconnect, a host edit or a permissions change.
type PromptProps = { s: Snapshot; busy: boolean; watching?: boolean };
export function RoomPrompts({
  joined,
  ...props
}: PromptProps & { joined: boolean }) {
  return joined ? <GuestPrompts {...props} /> : null;
}
function GuestPrompts({ s, busy, watching }: PromptProps) {
  const { access, live, settings } = useRoomFeed();
  const [invitation, show] = useState<Scheme>();
  const joined = useRef(false);
  const ready = !!s.room?.online && !!access && live;
  const theme = settings?.theme;
  const playing = s.view.board.decks.some(
    (d) => d.playing && d.owner === s.room?.role,
  );
  useLayoutEffect(() => () => chooseTheme(), []);
  useLayoutEffect(() => {
    if (!theme || access === "owner") chooseTheme();
  }, [theme, access]);
  useEffect(() => {
    if (!ready || !theme || playing || access === "owner") show(undefined);
    if (!ready || joined.current || !settings) return;
    joined.current = true;
    if (watching && access === "listener") return;
    if (!playing && access !== "owner") show(decodeScheme(theme));
  }, [ready, theme, playing, access, settings, watching]);
  const preview =
    ready && !playing && !!theme && access !== "owner" && invitation;
  return (
    <>
      {preview && !busy && (
        <ThemePreview scheme={preview} close={() => show(undefined)} />
      )}
      <LibraryInvitation s={s} busy={busy || !!preview} />
    </>
  );
}
