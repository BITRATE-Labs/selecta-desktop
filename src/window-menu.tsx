import { invoke } from "@tauri-apps/api/core";
import type { KeyboardEvent } from "react";
import { complain } from "./api";
import type { Point } from "./crate";
import { Flyout } from "./library-menus";
import { request } from "./window-tools";

export type OpenedMenu = { at: Point; maximized: boolean };

/** Opens once Windows has said whether the window is maximized. */
export function openWindowMenu(at: Point, show: (menu: OpenedMenu) => void) {
  void invoke<boolean>("caption", { action: "maximized" }).then(
    (maximized) => show({ at, maximized }),
    complain,
  );
}

/** The menu Windows gives a title bar. Its own one holds the window's thread,
 * and with it every deck on the page, for as long as it is open. */
export function WindowMenuList({
  menu: { at, maximized },
  close,
}: {
  menu: OpenedMenu;
  close: () => void;
}) {
  const items = [
    ["Restore", "r", "toggle", maximized],
    ["Move", "m", "move", !maximized],
    ["Size", "s", "size", !maximized],
    ["Minimize", "n", "minimize", true],
    ["Maximize", "x", "toggle", !maximized],
    ["Close", "c", "close", true],
  ] as const;
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    const list = [
      ...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
    ];
    const i = list.indexOf(e.target as HTMLButtonElement);
    if (e.key === "ArrowDown") list[(i + 1) % list.length].focus();
    else if (e.key === "ArrowUp") list.at((i < 0 ? 0 : i) - 1)?.focus();
    else if (e.ctrlKey || e.altKey || e.metaKey) return;
    else {
      const key = e.key.toLowerCase();
      const button = list.find((b) => b.ariaKeyShortcuts === key);
      if (!button) return;
      button.click();
    }
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <Flyout
      at={at}
      label="Window"
      close={close}
      // Alt+Space also works over an open dialog.
      parent={[...document.querySelectorAll<HTMLElement>("dialog:modal")].at(
        -1,
      )}
    >
      <div role="menu" className="trackOptions" onKeyDown={keyDown}>
        {items.map(([name, key, action, enabled]) => (
          <button
            key={name}
            type="button"
            role="menuitem"
            className="bare"
            data-id={"window-menu-" + name.toLowerCase()}
            aria-keyshortcuts={key}
            disabled={!enabled}
            onClick={() => {
              close();
              request(action);
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </Flyout>
  );
}
