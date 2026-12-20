import { useEffect, useRef, useState } from "react";
import { Icon, type Glyph } from "./icons";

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
  const close = () => pick("");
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
  function focus(last = false) {
    requestAnimationFrame(() =>
      Array.from(
        root.current?.querySelectorAll<HTMLButtonElement>(
          ".menuList button:not(:disabled)",
        ) ?? [],
      )
        .at(last ? -1 : 0)
        ?.focus(),
    );
  }
  return (
    <div
      ref={root}
      className="menuBar"
      role="menubar"
      aria-label="Application"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          close();
      }}
      onKeyDown={(e) => {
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
          focus();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const list = Array.from(
            root.current!.querySelectorAll<HTMLButtonElement>(
              ".menuList button:not(:disabled)",
            ),
          );
          const i = list.indexOf(document.activeElement as HTMLButtonElement);
          list[
            i === -1
              ? 0
              : (i + (e.key === "ArrowDown" ? 1 : -1) + list.length) %
                list.length
          ]?.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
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
                focus();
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
                  role={item.selected == null ? "menuitem" : "menuitemcheckbox"}
                  aria-checked={item.selected}
                  disabled={item.unavailable || !!lacking(item)}
                  data-hint={lacking(item)}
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
                  {item.key && <kbd>{item.key}</kbd>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
