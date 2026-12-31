import type { ReactNode } from "react";
import { Icon, type Glyph } from "./icons";
import "./empty.css";

type State = "busy" | "failed";
/** What a place shows when it has nothing to list: a picture, a name, one
 * short line if it says something, and what to do. Loading and failed too. */
export function Empty({
  icon,
  name,
  note,
  state,
  small,
  id,
  children,
}: {
  icon?: Glyph;
  name: ReactNode;
  note?: ReactNode;
  state?: State | false;
  /** One line, for a short list among other controls. */
  small?: boolean;
  id?: string;
  children?: ReactNode;
}) {
  const picture = state === "failed" ? "warning" : icon;
  return (
    <div
      className={small ? "emptyState small" : "emptyState"}
      data-state={state || undefined}
      data-id={id}
    >
      {state === "busy" ? (
        <i className="busyRing" aria-hidden="true" />
      ) : (
        picture && <Icon name={picture} size={small ? 16 : 28} />
      )}
      <div role={state === "failed" ? "alert" : "status"}>
        <b>{name}</b>
        {note && <span>{note}</span>}
      </div>
      {children && <div className="emptyActions">{children}</div>}
    </div>
  );
}

/** The failed screen: what went wrong and another try. */
export function Failed({
  problem,
  retry,
  small,
  id,
}: {
  problem: string;
  retry: () => void;
  small?: boolean;
  id?: string;
}) {
  return (
    <Empty state="failed" name={problem} small={small}>
      <button type="button" data-id={id} onClick={retry}>
        <Icon name="reset" size={14} />
        Try again
      </button>
    </Empty>
  );
}
