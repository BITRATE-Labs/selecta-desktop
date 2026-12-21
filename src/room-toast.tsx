import { useEffect, useRef, useState } from "react";
import { roomPresence } from "./room-presence";
import type { RoomRead } from "./shell-rules";
import "./room-toast.css";

export function RoomToast({
  room,
  hidden = false,
}: {
  room: RoomRead;
  hidden?: boolean;
}) {
  const [read] = useState(roomPresence);
  const [text, set] = useState("");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const message = read(room, performance.now());
    if (!message) return;
    set(message);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => set(""), 3000);
  }, [read, room]);
  return text && !hidden ? (
    <div className="roomToast" role="status" dir="auto">
      {text}
    </div>
  ) : null;
}
