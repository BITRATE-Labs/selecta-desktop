import { createContext, useId, useState } from "react";
import type { Snapshot } from "./api";
import { Icon } from "./icons";
import { setSetting, useSetting } from "./settings-store";

// The composer belongs to the DJ, even while moving it between the menu
// and a sidebar. Changing this portal target leaves the desk mounted.
export const ChatHost = createContext<HTMLElement | null>(null);

export function useChatDock(
  s: Snapshot,
  available: number,
  minDesk: number,
  library: boolean,
  sideLibrary: boolean,
) {
  const [host, mount] = useState<HTMLElement | null>(null);
  const chosen = useSetting("room.chatDock");
  const g = s.room?.group;
  const me = g?.people.find((p) => p.role === s.room?.role);
  const active =
    chosen !== "menu" &&
    !s.review &&
    s.room?.online &&
    !g?.ended &&
    g?.settings?.annotations &&
    g.settings.chat_and_pins &&
    me?.live &&
    me.access !== "listener";
  const beside = chosen.startsWith("library-");
  // A narrower window can borrow library space before squeezing the decks.
  // Keep the preference so it comes back when the library or window expands.
  const lower = beside || available < minDesk + 224;
  const room =
    available - (lower ? (sideLibrary ? minDesk + 380 : 460) : minDesk);
  const width = Math.min(
    room,
    Math.max(264, Math.min(390, Math.round(available * 0.19))),
  );
  const zone =
    active && width >= 224 && (!lower || library)
      ? lower
        ? "library"
        : "full"
      : undefined;
  const side = zone ? (chosen.endsWith("left") ? "left" : "right") : undefined;
  return { host, mount, zone, side, width };
}

const positions = [
  ["left", "Full height on the left"],
  ["right", "Full height on the right"],
  ["library-left", "Beside the library on the left"],
  ["library-right", "Beside the library on the right"],
] as const;

export function ChatPosition({
  docked,
  close,
}: {
  docked: boolean;
  close: () => void;
}) {
  const id = useId();
  const selected = useSetting("room.chatDock");
  const activity = useSetting("room.chatActivity");
  const move = (value: string) => {
    if (!docked) close();
    setSetting("room.chatDock", value);
  };
  return (
    <div className="chatPosition" role="group" aria-label="DJ chat">
      <strong>DJ chat</strong>
      <button
        type="button"
        className="bare"
        aria-label="Chat options"
        data-hint="Chat options"
        data-id="chat-options"
        popoverTarget={id}
      >
        <Icon name="settings" size={16} />
      </button>
      <div id={id} popover="auto" className="chatSettings">
        <label className="check">
          <input
            type="checkbox"
            data-id="chat-activity"
            checked={activity}
            onChange={(e) => setSetting("room.chatActivity", e.target.checked)}
          />
          Activity
        </label>
        <div role="group" aria-label="Position">
          {positions.map(([value, name]) => {
            const left = value.endsWith("left");
            const library = value.startsWith("library-");
            return (
              <button
                type="button"
                key={value}
                className="bare"
                aria-label={name}
                data-hint={name}
                data-id={"chat-" + value}
                aria-pressed={selected === value}
                onClick={() => move(value)}
              >
                <svg
                  width="20"
                  height="16"
                  viewBox="0 0 20 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <rect
                    x="0.75"
                    y="0.75"
                    width="18.5"
                    height="14.5"
                    rx="1"
                    stroke="currentColor"
                  />
                  <path d="M1 7h18" stroke="currentColor" opacity=".58" />
                  <rect
                    x={left ? 2 : 13}
                    y={library ? 8 : 2}
                    height={library ? 6 : 12}
                    width="5"
                    fill="currentColor"
                  />
                </svg>
              </button>
            );
          })}
        </div>
      </div>
      {(docked || selected !== "menu") && (
        <button
          type="button"
          className="bare"
          data-id="chat-menu"
          aria-label="Move chat to the smiley menu"
          data-hint="Move chat to the smiley menu"
          onClick={() => move("menu")}
        >
          <Icon name="close" size={15} />
        </button>
      )}
    </div>
  );
}
