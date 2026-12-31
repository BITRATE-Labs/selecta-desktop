import { useEffect, useLayoutEffect, useState } from "react";
import type { Person, RoomMessage } from "./api";
import { Icon } from "./icons";
import { Flyout } from "./library-menus";
import { distance, type Point } from "./pen-stroke";
import { sendAnnotation } from "./public-rooms";
import { acceptsPen } from "./room-drawing";

type Drawing = RoomMessage & { message: { kind: "drawing" } };
const drawings = (marks: RoomMessage[]) =>
  marks.filter((m): m is Drawing => m.message.kind === "drawing");
const removable = ({ role, message }: Drawing, me: Person) =>
  !message.pinned ||
  role === me.role ||
  me.access === "owner" ||
  me.access === "moderator";

function nearest(marks: Drawing[], x: number, y: number) {
  let best: { id: number; away: number } | undefined;
  for (const { id, message } of marks) {
    const pin = document.querySelector(`[data-ink="${id}"]`);
    if (!pin) continue;
    const from = pin.getBoundingClientRect();
    const line = message.points.map(([px, py]): Point => [
      from.left + (px * innerWidth) / 10000,
      from.top + (py * innerHeight) / 10000,
    ]);
    const away = distance(line, [x, y]);
    if (!best || away <= best.away) best = { id, away };
  }
  return best;
}

async function remove({ id, message }: Drawing) {
  // The room only dismisses a mark that is not pinned.
  if (
    message.pinned &&
    !(await sendAnnotation({ kind: "set_pin", id, pinned: false }))
  )
    return;
  void sendAnnotation({ kind: "dismiss", id });
}

type At = { clientX: number; clientY: number; target: EventTarget | null };
let offer: ((e: At, reach: number) => boolean) | undefined;

/** Strokes let every click through. A right-click on one offers to remove it.
 * Beside one, the menu of a track, cue or pad comes first. Whatever is left
 * asks here before it opens the settings of a whole pane. */
export const strokeMenu = (e: At) => !!offer?.(e, 12);

export function StrokeMenu({
  marks,
  me,
}: {
  marks: RoomMessage[];
  me: Person;
}) {
  const [menu, open] = useState<{ id: number; at: { x: number; y: number } }>();
  useLayoutEffect(() => {
    offer = ({ clientX: x, clientY: y, target }, reach) => {
      if (!(target instanceof Element) || !acceptsPen(target)) return false;
      const mine = drawings(marks).filter((m) => removable(m, me));
      const hit = nearest(mine, x, y);
      if (!hit || hit.away > reach) return false;
      open({ id: hit.id, at: { x, y } });
      return true;
    };
    return () => void (offer = undefined);
  }, [marks, me]);
  useEffect(() => {
    const show = (e: MouseEvent) => {
      if (e.button !== 2 || !offer?.(e, 4)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("contextmenu", show, true);
    return () => window.removeEventListener("contextmenu", show, true);
  }, []);
  const all = drawings(marks);
  const mark = all.find((m) => m.id === menu?.id);
  if (!menu || !mark || !removable(mark, me)) return null;
  const close = () => open(undefined);
  const more = all.some(
    (m) => m !== mark && m.role === me.role && !m.message.pinned,
  );
  return (
    <Flyout at={menu.at} label="Drawing" close={close}>
      <div className="trackOptions">
        <button
          type="button"
          className="bare"
          data-id="remove-drawing"
          onClick={() => {
            close();
            void remove(mark);
          }}
        >
          <Icon name="trash" /> Remove drawing
        </button>
        {more && (
          <button
            type="button"
            className="bare"
            data-id="clear-my-drawings"
            onClick={() => {
              close();
              void sendAnnotation({ kind: "clear_drawings", all: false });
            }}
          >
            <Icon name="trash" />{" "}
            {all.some((m) => m.message.pinned)
              ? "Clear my unpinned drawings"
              : "Clear my drawings"}
          </button>
        )}
      </div>
    </Flyout>
  );
}
