import { useEffect, useRef, useState } from "react";
import { Icon, type Glyph } from "./icons";
import { ariaKeys } from "./shortcuts";

type Item = {
  id?: string;
  name: string;
  run: () => void;
  icon?: Glyph;
  key?: string;
  unavailable?: boolean;
  selected?: boolean;
  hidden?: boolean;
};
// The website marks items whose feature it lacks (web/PARITY.md, menu
// items) with the reason; Selecta for Windows defines no such function.
const lacking = (item: Item) =>
  (
    globalThis as { selectaUnavailable?: (item: string) => string | undefined }
  ).selectaUnavailable?.(item.id ?? item.name);
export function MenuBar({ items }: { items: Record<string, Item[]> }) {
  const root = useRef<HTMLDivElement>(null);
  const [menu, pick] = useState("");
  const [expanded, expand] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    pick("");
    expand(false);
  };
  const all = Object.keys(items);
  const shown = (m: string) => items[m].filter((item) => !item.hidden);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", close);
    };
  }, []);
  function enabledItems() {
    return Array.from(
      root.current?.querySelectorAll<HTMLButtonElement>(
        ".menuList button:not(:disabled)",
      ) ?? [],
    );
  }
  function focusFirst() {
    requestAnimationFrame(() => enabledItems()[0]?.focus());
  }
  function moveFocus(down: boolean) {
    const list = enabledItems();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = i < 0 ? 0 : (i + (down ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  }
  return (
    <div
      ref={root}
      className={"menuSlot" + (expanded ? " expanded" : "")}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          close();
      }}
      onKeyDown={(e) => {
        if (expanded && e.key === "Escape") {
          close();
          trigger.current?.focus();
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (!menu) return;
        if (e.key === "Escape") {
          close();
          root.current
            ?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')
            ?.focus();
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          pick(
            all[
              (all.indexOf(menu) +
                (e.key === "ArrowRight" ? 1 : -1) +
                all.length) %
                all.length
            ],
          );
          focusFirst();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          moveFocus(e.key === "ArrowDown");
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button
        ref={trigger}
        className="bare menuTrigger"
        aria-expanded={expanded}
        onClick={() => {
          if (expanded) close();
          else expand(true);
        }}
      >
        Menu
      </button>
      <div className="menuBar" role="menubar" aria-label="Application">
        {all.map((m) => (
          <div
            key={m}
            onMouseEnter={() => {
              if (menu) pick(m);
            }}
          >
            <button
              role="menuitem"
              className="bare"
              data-id={"menu-" + m}
              aria-expanded={menu === m}
              aria-haspopup="menu"
              onClick={() => pick(menu === m ? "" : m)}
              onKeyDown={(e) => {
                if (!menu && e.key === "ArrowDown") {
                  e.preventDefault();
                  pick(m);
                  focusFirst();
                }
              }}
            >
              {m}
            </button>
            {menu === m && (
              <div role="menu" className="menuList">
                {shown(m).map((item) => (
                  <button
                    key={item.name}
                    data-id={item.id}
                    role={
                      item.selected == null ? "menuitem" : "menuitemcheckbox"
                    }
                    aria-checked={item.selected}
                    disabled={item.unavailable || !!lacking(item)}
                    data-hint={lacking(item)}
                    aria-keyshortcuts={ariaKeys(item.key)}
                    onClick={() => {
                      close();
                      item.run();
                    }}
                  >
                    {item.selected ? (
                      <Icon name="check" />
                    ) : item.icon ? (
                      <Icon name={item.icon} />
                    ) : (
                      <i />
                    )}
                    {item.name}
                    {item.key && <kbd aria-hidden="true">{item.key}</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
