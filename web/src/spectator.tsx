import type { RoomView } from "./room";
import { surface } from "./spectator-controls";

export function Cursors({ points }: { points: RoomView["pointers"] }) {
  return (
    <div className="spectatorCursors">
      {points?.map((p) => {
        const label = surface(p.target);
        if (!label) return null;
        return (
          <div key={p.role} className={p.click ? "pressed" : ""}>
            <strong>{p.name || "DJ"}</strong>
            <span>{label}</span>
            <svg
              aria-hidden="true"
              viewBox="0 0 100 26"
              width="100"
              height="26"
            >
              <path stroke="currentColor" opacity=".45" d="M5 13H95" />
              <path
                transform={
                  "translate(" +
                  (3 + p.x * 0.084) +
                  " " +
                  (2 + p.y * 0.01) +
                  ")"
                }
                fill="currentColor"
                stroke="#10151c"
                d="M0 0L13 7L7 8L5 14Z"
              />
            </svg>
          </div>
        );
      })}
    </div>
  );
}
