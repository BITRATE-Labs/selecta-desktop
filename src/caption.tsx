import { Friends } from "./friends";
import { version as appVersion } from "../package.json";
import { invoke } from "@tauri-apps/api/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Avatar } from "./room-people";
import { getVrdexProfile, showVrdexPictures } from "./vrdex-data";
import { savedName, saveName } from "./name-step";
import { djName, nameLimit, updateButton } from "./shell-rules";
import { complain, type Room, type Snapshot } from "./api";
import { Icon } from "./icons";
import { Logo } from "./widgets";
import { request } from "./window-tools";
import { useUpdates } from "./updates";
import { PlayRequests } from "./audience";
import { keys } from "./shortcuts";
import "./caption.css";

function isBar(e: MouseEvent) {
  const t = e.target;
  return (
    t instanceof Element &&
    (t === e.currentTarget || !!t.closest("[data-drag]"))
  );
}

// What the bar does without when it is full, first to last. caption.css says
// what each one is. The window buttons do not depend on this.
const spare =
  "names words menus clip panels visuals modes clock labels signs icons".split(
    " ",
  );
// All that is left over goes to the profile's drag area, so its width alone
// tells whether the rest fits.
function useFit() {
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = header.current!;
    const space = bar.querySelector(".captionSpace")!;
    let n = 0;
    let frame = 0;
    const fits = (without: number) => {
      n = without;
      bar.dataset.without = spare.slice(0, n).join(" ");
      return space.clientWidth >= 56;
    };
    const fit = () => {
      while (n && fits(n - 1));
      while (!fits(n) && n < spare.length) n++;
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(space);
    fit();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return header;
}

// Renders nothing until a newer version is known. Never forces a restart.
function UpdateButton({ open }: { open: () => void }) {
  const { state, restarting } = useUpdates();
  const button = updateButton(state, restarting);
  if (!button) return null;
  const hint = button.label.includes(button.version)
    ? button.label
    : "Selecta " + button.version + " · " + button.label;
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
}: {
  children: ReactNode;
  s: Snapshot;
  openUpdate: () => void;
}) {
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
    if ("__TAURI_INTERNALS__" in window && title)
      void invoke("caption", { action: { roomTitle: title } }).catch(complain);
    return () => {
      document.title = old;
      if ("__TAURI_INTERNALS__" in window && title)
        void invoke("caption", { action: { roomTitle: "" } }).catch(complain);
    };
  }, [title]);
  const header = useFit();
  useEffect(() => {
    const altSpace = (e: KeyboardEvent) => {
      // The desktop title bar has its own menu. Keep left Alt from
      // activating the host menu, leaving AltGr and chord events alone.
      if (
        e.code === "AltLeft" &&
        e.key === "Alt" &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.isComposing &&
        "__TAURI_INTERNALS__" in window
      ) {
        e.preventDefault();
        return;
      }
      if (e.altKey && e.code === "Space" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) request("menu");
      }
    };
    window.addEventListener("keydown", altSpace, true);
    return () => window.removeEventListener("keydown", altSpace, true);
  }, []);
  return (
    <header
      data-point="title"
      ref={header}
      onMouseDown={(e) => {
        if (e.button !== 0 || !isBar(e)) return;
        e.preventDefault();
        request(e.detail === 2 ? "toggle" : "drag");
      }}
      onContextMenu={(e) => {
        if (!isBar(e)) return;
        e.preventDefault();
        request("contextMenu");
      }}
    >
      <div className="brand">
        <button
          type="button"
          aria-label="Window menu"
          data-id="window-menu"
          onClick={() => request("menu")}
          onContextMenu={(e) => {
            e.preventDefault();
            request("contextMenu");
          }}
        >
          <Logo live />
        </button>
        <strong data-drag>
          Selecta
          <small data-drag>{appVersion}</small>
        </strong>
      </div>
      {children}
      <PlayRequests />
      <UpdateButton open={openUpdate} />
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
}: {
  room?: Room;
  openProfile: () => void;
  openSettings: () => void;
}) {
  const [local, refresh] = useState(identity);
  const [draft, edit] = useState(local.name);
  useEffect(() => {
    const update = () => refresh(identity());
    window.addEventListener("selecta-profile", update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener("selecta-profile", update);
      window.removeEventListener("storage", update);
    };
  }, []);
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
      <span className="profileDrag" data-drag />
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
          data-hint={"Settings · " + keys.settings}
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
