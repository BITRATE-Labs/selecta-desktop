import { Friends } from "./friends";
import { candidateBuild } from "./flags";
import { version as appVersion } from "../package.json";
import { invoke } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Avatar } from "./room-people";
import {
  getVrdexProfile,
  showVrdexPictures,
  watchDjProfile,
} from "./vrdex-data";
import { savedName, saveName } from "./name-step";
import { djName, nameLimit, updateButton } from "./shell-rules";
import { complain, type Room, type Snapshot } from "./api";
import { Icon } from "./icons";
import { TitleLogo } from "./title-logo";
import { request } from "./window-tools";
import { here, type Point } from "./crate";
import { openWindowMenu, WindowMenuList, type OpenedMenu } from "./window-menu";
import { useUpdates } from "./updates";
import { useUnseenNotes } from "./whats-new";
import { JoinAttention, JoinRequests } from "./join-requests";
import { keys, withKey } from "./shortcuts";
import { useBarFit } from "./fit-bar";
import "./caption.css";

function isBar(e: MouseEvent) {
  const t = e.target;
  return (
    t instanceof Element &&
    (t === e.currentTarget || t.matches(".brand") || !!t.closest("[data-drag]"))
  );
}

function below(button: Element): Point {
  const { left, bottom } = button.getBoundingClientRect();
  return { x: left, y: bottom };
}

// One after the other: two at once can arrive in the wrong order.
let named = Promise.resolve();
function nameWindow(roomTitle: string) {
  named = named
    .then(() => invoke<void>("caption", { action: { roomTitle } }))
    .catch(complain);
}

// Keep the window menu on click. Once the pointer travels, hand the move
// to the same native title-bar drag as the rest of the caption.
function WindowMenu({ open }: { open: (at: Point) => void }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);
  return (
    <button
      type="button"
      aria-label="Window menu"
      data-id="window-menu"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        start.current = { x: e.clientX, y: e.clientY };
        moved.current = false;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const at = start.current;
        if (!at || !e.isPrimary || !(e.buttons & 1)) return;
        if (Math.hypot(e.clientX - at.x, e.clientY - at.y) < 4) return;
        start.current = null;
        moved.current = true;
        e.currentTarget.releasePointerCapture(e.pointerId);
        request("drag");
      }}
      onLostPointerCapture={() => {
        start.current = null;
      }}
      onClick={(e) => {
        if (!moved.current || e.detail === 0) open(below(e.currentTarget));
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        open(below(e.currentTarget));
      }}
    >
      <TitleLogo />
    </button>
  );
}

// What the bar does without when it is full, first to last. caption.css says
// what each one is. The window buttons do not depend on this.
const spare =
  "names words menus clip panels visuals modes clock labels signs icons reactions".split(
    " ",
  );
// Renders nothing until a newer version is known. Never forces a restart.
function UpdateButton({
  open,
  notes,
}: {
  open: () => void;
  /** Set after an update, until the notes have been open. */
  notes?: () => void;
}) {
  const { state, flow, restarting } = useUpdates();
  const button = updateButton(state, restarting);
  if (!button)
    return notes ? (
      <button
        type="button"
        className="updateButton bare"
        data-id="title-updated"
        aria-haspopup="dialog"
        data-hint="What’s new"
        onClick={notes}
      >
        <Icon name="check" size={15} />
        Updated to {appVersion}
      </button>
    ) : null;
  const hint =
    flow?.hold ||
    (button.label.includes(button.version)
      ? button.label
      : "Selecta " + button.version + " · " + button.label);
  return (
    <button
      type="button"
      className={"updateButton" + (button.ready ? " bare" : "")}
      data-id="title-update"
      aria-label={hint}
      aria-haspopup="dialog"
      data-hint={hint}
      disabled={restarting}
      onClick={open}
    >
      <Icon name="update" size={15} />
      {button.label}
      {button.ready && <span>{button.version}</span>}
    </button>
  );
}

export function Caption({
  children,
  s,
  openUpdate,
  openNotes,
}: {
  children: ReactNode;
  s: Snapshot;
  openUpdate: () => void;
  openNotes: () => void;
}) {
  const unread = useUnseenNotes();
  const [menu, showMenu] = useState<OpenedMenu>();
  const closeMenu = useCallback(() => showMenu(undefined), []);
  const desktop = "__TAURI_INTERNALS__" in window;
  const notesLabel = "What’s new in Selecta " + appVersion;
  const group = s.room?.group;
  const title =
    group && !group.ended
      ? group.settings?.listing ||
        group.people.find((p) => p.access === "owner")?.name ||
        "B2B room"
      : "";
  useEffect(() => {
    const old = document.title;
    if (title) document.title = title + " | Selecta";
    if (desktop && title) nameWindow(title);
    return () => {
      document.title = old;
      if (desktop && title) nameWindow("");
    };
  }, [title, desktop]);
  const header = useBarFit(".captionSpace", s?.review ? 56 : 96, spare);
  useEffect(() => {
    if (!desktop) return;
    const altSpace = (e: KeyboardEvent) => {
      // The desktop title bar has its own menu. Keep left Alt from
      // activating the host menu, leaving AltGr and chord events alone.
      if (
        e.code === "AltLeft" &&
        e.key === "Alt" &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.isComposing
      ) {
        e.preventDefault();
        return;
      }
      if (e.altKey && e.code === "Space" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const button = document.querySelector('[data-id="window-menu"]');
        if (!e.repeat && button) openWindowMenu(below(button), showMenu);
      }
    };
    window.addEventListener("keydown", altSpace, true);
    return () => window.removeEventListener("keydown", altSpace, true);
  }, [desktop]);
  return (
    <header
      data-point="title"
      ref={header}
      onMouseDown={(e) => {
        if (!desktop || e.button !== 0 || !isBar(e)) return;
        e.preventDefault();
        request(e.detail === 2 ? "toggle" : "drag");
      }}
      onContextMenu={(e) => {
        if (!desktop || !isBar(e)) return;
        // Under the bar, where the window buttons cannot cover it.
        const { y } = below(e.currentTarget);
        openWindowMenu({ x: here(e).x, y }, showMenu);
      }}
    >
      <div className="brand">
        {desktop ? (
          <WindowMenu open={(at) => openWindowMenu(at, showMenu)} />
        ) : (
          <span className="webMark" aria-hidden="true">
            <TitleLogo />
          </span>
        )}
        <strong data-drag>Selecta</strong>
        <button
          type="button"
          className="titleVersion"
          data-candidate={candidateBuild() || undefined}
          data-id="title-version"
          aria-label={notesLabel}
          data-hint={notesLabel}
          data-unread={unread || undefined}
          onClick={openNotes}
        >
          {appVersion}
          {candidateBuild() && " Candidate"}
        </button>
      </div>
      {children}
      <JoinRequests bar />
      <JoinAttention />
      <UpdateButton open={openUpdate} notes={unread ? openNotes : undefined} />
      {menu && <WindowMenuList menu={menu} close={closeMenu} />}
    </header>
  );
}

function identity() {
  return {
    name: savedName(),
    profile: getVrdexProfile() ?? undefined,
    pictures: showVrdexPictures(),
  };
}
export function ProfileControl({
  room,
  openProfile,
  openSettings,
  children,
}: {
  room?: Room;
  openProfile: () => void;
  openSettings: () => void;
  children?: ReactNode;
}) {
  const [local, refresh] = useState(identity);
  const [draft, edit] = useState(local.name);
  useEffect(() => watchDjProfile(() => refresh(identity())), []);
  const group = room?.group;
  const me = group?.people.find((p) => p.role === room?.role);
  const name = me?.name || local.name || "DJ";
  const title =
    group && !group.ended
      ? group.settings?.listing ||
        group.people.find((p) => p.access === "owner")?.name ||
        "B2B room"
      : "";
  const close = () => document.getElementById("dj-profile")?.hidePopover();
  return (
    <div className="grow captionSpace">
      {children ? (
        <div className="captionLookup">
          <span className="profileDrag" data-drag />
          {children}
          <span className="profileDrag" data-drag />
        </div>
      ) : (
        <span className="profileDrag" data-drag />
      )}
      <button
        className="bare profileButton"
        aria-label={"DJ profile, " + name}
        data-hint="DJ profile and settings"
        popoverTarget="dj-profile"
        onClick={(e) => {
          edit(local.name || me?.name || "");
          const r = e.currentTarget.getBoundingClientRect();
          const p = document.getElementById("dj-profile")!;
          p.style.left =
            Math.max(
              6,
              Math.min(window.innerWidth - 272, r.left + r.width / 2 - 132),
            ) + "px";
          p.style.top = r.bottom + 6 + "px";
        }}
      >
        <Avatar
          key={String(local.pictures)}
          person={{ role: room?.role ?? "solo", name, profile: local.profile }}
        />
        <span className="profileName" data-hint-clip>
          {name}
        </span>
      </button>
      {title && title !== name && (
        <span className="roomCaption" data-drag data-hint-clip>
          {title}
        </span>
      )}
      <span className="profileDrag" data-drag />
      <div id="dj-profile" popover="auto" className="profileMenu">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const next = djName(draft);
            if (next) {
              saveName(next);
              close();
            }
          }}
        >
          <label>
            {me ? "DJ name for your next room" : "DJ name"}
            <input
              maxLength={nameLimit}
              value={draft}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={!djName(draft) || djName(draft) === local.name}
          >
            Save
          </button>
        </form>
        {title && <div className="profileRoom">Room · {title}</div>}
        {import.meta.env.VITE_SELECTA_FRIENDS === "true" && (
          <Friends room={room} name={local.name} closeMenu={close} />
        )}
        {"__TAURI_INTERNALS__" in window && (
          <button
            className="bare"
            onClick={() => {
              close();
              openProfile();
            }}
          >
            VRDex profile…
          </button>
        )}
        <button
          className="bare"
          data-hint={withKey("Settings", keys.settings)}
          onClick={() => {
            close();
            openSettings();
          }}
        >
          Settings…
        </button>
      </div>
    </div>
  );
}
