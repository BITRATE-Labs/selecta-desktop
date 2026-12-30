import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Pop, Logo } from "./widgets";
import { Icon } from "./icons";
import "./selecta-surface.css";

// Keep the panes mounted so selections, scroll positions and filters survive.
export function SelectaSurface({
  host,
  signIn,
  close,
  children,
}: {
  host?: HTMLElement | null;
  signIn: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!host) return;
    const grid = host.querySelector<HTMLElement>(":scope > .paneGrid");
    const prior = document.activeElement;
    const wasInert = grid?.inert ?? false;
    if (grid) grid.inert = true;
    const region = panel.current!;
    region.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open], :popover-open, .menuList")
      )
        return;
      if (
        event.target instanceof HTMLInputElement &&
        event.target.type === "search" &&
        event.target.value
      )
        return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      if (grid) grid.inert = wasInert;
      if (
        prior instanceof HTMLElement &&
        prior.isConnected &&
        region.contains(document.activeElement)
      )
        prior.focus({ preventScroll: true });
    };
  }, [host, close]);

  if (!host)
    return (
      <Pop
        close={close}
        title={signIn ? "Selecta account" : "Selecta Cloud"}
        heading={
          signIn ? (
            <h2 className="selBrand">
              <Logo /> Selecta account
            </h2>
          ) : undefined
        }
      >
        {children}
      </Pop>
    );
  return createPortal(
    <section
      className="cloudLibrary"
      ref={panel}
      tabIndex={-1}
      aria-label="Selecta Cloud"
    >
      {children}
    </section>,
    host,
  );
}

export function BackToLibrary({ close }: { close: () => void }) {
  return (
    <button
      type="button"
      className="bare cloudBack"
      data-id="selecta-library"
      onClick={close}
      aria-label="Back to library"
      data-hint="Back to library · Esc"
    >
      <Icon name="arrow" reverse size={15} />
      <span>Library</span>
    </button>
  );
}
