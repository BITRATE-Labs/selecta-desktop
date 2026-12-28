import { Fragment, useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { ariaKeys } from "./shortcuts";
import { lacking, type MenuItems } from "./menu-actions";

export function MenuBar({ items }: { items: MenuItems }) {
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
        aria-controls="app-menus"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          e.stopPropagation();
          expand(true);
          requestAnimationFrame(() =>
            root.current
              ?.querySelector<HTMLButtonElement>(".menuBar > div > button")
              ?.focus(),
          );
        }}
        onClick={() => {
          if (expanded) close();
          else expand(true);
        }}
      >
        Menu
      </button>
      <div
        className="menuBar"
        id="app-menus"
        role="menubar"
        aria-label="Application"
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
                  focusFirst();
                }
              }}
            >
              {m}
            </button>
            {menu === m && (
              <div
                role="menu"
                aria-label={m}
                className="menuList"
                data-agent-secret={m === "Profiles" ? "" : undefined}
              >
                {shown(m).map((item, i) => (
                  <Fragment key={item.id ?? item.name}>
                    {typeof item.separate === "string" ? (
                      <div className="menuGroup">{item.separate}</div>
                    ) : (
                      i > 0 && item.separate && <hr />
                    )}
                    <button
                      data-id={item.id}
                      role={
                        item.selected == null ? "menuitem" : "menuitemcheckbox"
                      }
                      aria-checked={item.selected}
                      disabled={item.unavailable || !!lacking(item)}
                      data-hint={lacking(item)}
                      aria-keyshortcuts={ariaKeys(item.key)}
                      onClick={(event) => {
                        close();
                        item.run(event.nativeEvent);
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
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
