import { useCallback, useState, useEffect, useRef } from "react";
import { callBP, type Activity, type Quality } from "./beatport";
import type { Work } from "./beatport-account";
export function quality(): Quality {
  const q = localStorage.getItem("bpQuality");
  return q === "high" || q === "medium" ? q : "lossless";
}
export function useBeatportActivity() {
  const [activity, status] = useState<Activity>(),
    [busy, working] = useState(false),
    [message, report] = useState(""),
    [error, warn] = useState("");
  const serial = useRef(0),
    pending = useRef(false);
  const update = useCallback(async () => {
    const request = ++serial.current,
      next = await callBP<Activity>("status");
    if (request === serial.current) status(next);
  }, []);
  useEffect(() => {
    let alive = true,
      handle: number;
    async function poll() {
      try {
        await update();
        if (alive) handle = window.setTimeout(poll, active ? 475 : 2400);
      } catch (e) {
        if (alive) warn(String(e));
      }
    }
    const active =
      activity?.task.active ||
      activity?.scan?.active ||
      activity?.sync.running ||
      busy;
    void poll();
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [
    update,
    activity?.task.active,
    activity?.scan?.active,
    activity?.sync.running,
    busy,
  ]);
  const work: Work = (fn) => {
    if (pending.current) return;
    pending.current = true;
    working(true);
    report("");
    warn("");
    void fn()
      .catch((e) => {
        if (String(e) !== "Sign-in cancelled") warn(String(e));
      })
      .finally(() => {
        working(false);
        pending.current = false;
        void update().catch((e) => warn(String(e)));
      });
  };
  const download = (tracks: string[], format: Quality) =>
    work(async () => {
      const res = await callBP<{ added: number; paused: boolean }>("download", {
        tracks,
        quality: format,
      });

      report(
        res.paused
          ? "Added to the paused queue. Resume in Downloads."
          : !res.added
            ? "Already in the queue"
            : res.added === 1
              ? "Track queued"
              : res.added.toLocaleString() + " tracks queued",
      );
      await update();
    });

  return {
    activity,
    busy,
    message,
    report,
    error,
    warn,
    update,
    work,
    pending,
    download,
  };
}
