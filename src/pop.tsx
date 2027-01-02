import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { DialogClose, useDismissal, type Dismissal } from "./modal";
import { WindowTools } from "./window-tools";

export function Pop({
  closeId,
  dismissal = "any",
  title,
  heading,
  scrollBody,
  close,
  space,
  page,
  children,
}: {
  title: string;
  /** Fills the window. Its heading leads back, so no X beside the window's. */
  page?: boolean;
  heading?: ReactNode;
  /** Keep the header and its controls above the content scrollbar. */
  scrollBody?: boolean;
  closeId?: string;
  dismissal?: Dismissal;
  close: () => void;
  /** What Space does in this window, in place of the focused control. */
  space?: () => void;
  children: ReactNode;
}) {
  const r = useRef<HTMLDialogElement>(null);
  useDismissal(r, close, dismissal);
  useLayoutEffect(() => {
    const el = r.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!space) return;
    // On the page: a button that turns off takes the focus out of the window.
    const press = (e: KeyboardEvent) => {
      if (e.key !== " " || e.ctrlKey || e.altKey || e.metaKey) return;
      const at = e.target as Node;
      if (at !== document.body && !r.current!.contains(at)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) space();
    };
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  }, [space]);
  return (
    <dialog ref={r} aria-label={title}>
      <div className="popHead">
        {heading ?? <h2>{title}</h2>}
        {!page && <DialogClose id={closeId} close={close} policy={dismissal} />}
      </div>
      {scrollBody ? <div className="popScroll">{children}</div> : children}
      <WindowTools leave={page ? close : undefined} />
    </dialog>
  );
}
