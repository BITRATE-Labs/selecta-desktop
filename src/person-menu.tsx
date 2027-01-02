// Right-click a DJ anywhere in the room: a deck's owner, a face in the title
// bar, the voice chat or the people list. The same menu as on a name in chat.
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { roleName, type Person, type Room, type RoomGroup } from "./api";
import { ChatMenu, type ChatTarget } from "./chat-menu";
import { ConfirmAction, type Choice } from "./room-people";
import { Pop } from "./widgets";

export function PersonMenus({ room, group }: { room: Room; group: RoomGroup }) {
  const [target, aim] = useState<ChatTarget>();
  const [asked, ask] = useState<{ person: Person; action: Choice }>();
  const close = useCallback(() => aim(undefined), []);
  const done = () => ask(undefined);
  const { people } = group;
  useEffect(() => {
    const open = (e: MouseEvent) => {
      const spot = (e.target as Element).closest?.<HTMLElement>("[data-voice]");
      const person = people.find((p) => p.role === spot?.dataset.voice);
      if (!spot || !person || person.role === room.role) return;
      e.preventDefault();
      e.stopPropagation();
      aim({
        at: { x: e.clientX, y: e.clientY },
        parent: spot.closest("dialog"),
        person,
      });
    };
    window.addEventListener("contextmenu", open, true);
    return () => window.removeEventListener("contextmenu", open, true);
  }, [people, room.role]);
  return (
    <>
      {target && (
        <ChatMenu
          target={target}
          r={room}
          g={group}
          name={(role) => roleName(role, group)}
          close={close}
          pick={(person, action) => ask({ person, action })}
        />
      )}
      {asked &&
        createPortal(
          <Pop title={asked.action.prompt} close={done}>
            <ConfirmAction
              titled
              {...asked}
              me={room.role}
              cancel={done}
              done={done}
            />
          </Pop>,
          document.body,
        )}
    </>
  );
}
