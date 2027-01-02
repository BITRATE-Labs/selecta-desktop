import { useEffect, useRef, useState } from "react";
import { send } from "./api";
import { readFriends, SelectaError } from "./selecta-data";

const every = 25_000;
export type Remote<T> = {
  /** Undefined while loading. */
  data: T | undefined;
  problem: string;
  put: (next: T) => void;
  reload: () => void;
};
/** Something on the service, read once and again while `watch` is on. */
export function useRemote<T>(
  on: boolean,
  watch: boolean,
  ask: () => Promise<T>,
  refused: (error: unknown) => void,
): Remote<T> {
  const [data, set] = useState<T>();
  const [problem, warn] = useState("");
  const [round, again] = useState(0);
  const latest = useRef(0);
  const calls = useRef({ ask, refused });
  calls.current = { ask, refused };
  useEffect(() => {
    if (!on) set(undefined);
  }, [on]);
  useEffect(() => {
    if (!on) return;
    const load = () => {
      const mine = ++latest.current;
      calls.current.ask().then(
        (next) => {
          if (mine !== latest.current) return;
          warn("");
          set(next);
        },
        (error) => {
          if (mine !== latest.current) return;
          warn(error instanceof SelectaError ? error.message : String(error));
          calls.current.refused(error);
        },
      );
    };
    load();
    const turn = latest;
    const timer = watch ? window.setInterval(load, every) : 0;
    return () => {
      ++turn.current;
      clearInterval(timer);
    };
  }, [on, watch, round]);
  return {
    data,
    problem,
    put: (next) => {
      ++latest.current;
      warn("");
      set(next);
    },
    reload: () => again((n) => n + 1),
  };
}
export const askFriends = async (member: string) =>
  readFriends(await send<unknown>("selecta", { op: "friends", member }));
