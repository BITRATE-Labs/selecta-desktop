import { createContext } from "react";
import { send } from "./api";
import type { Progress } from "./music";
import type { EntryPoint, SourceTrack } from "./beatport-data";
export * from "./beatport-data";
export const OpenBeatport = createContext<
  ((request?: EntryPoint) => void) | null
>(null);
export const callBP = <T = void>(
  op: string,
  params: Record<string, unknown> = {},
) => send<T>("beatport", { op, ...params });
export type Account = {
  configured: boolean;
  signed: boolean;
  signing: boolean;
  canRemember: boolean;
  remember: boolean;
  lab: boolean;
  native: boolean;
};
export type Activity = {
  account: Account;
  scan: Progress | null;
  folder: string;
  purchases?: string | null;
  waiting: string[];
  task: {
    active: boolean;
    checking: boolean;
    cancelling: boolean;
    bytes: number;
    current: string;
    title: string;
    total: number;
    complete: number;
    skipped: number;
    errors: { id: string; message: string; recording?: SourceTrack }[];
  };
};
export type Quality = "lossless" | "high" | "medium";
export type Batch = {
  kind: "playlist" | "release" | "chart";
  id: string;
  name: string;
};
export type RemoteList = {
  id: string;
  name: string;
  count?: number;
  updated?: string;
};
export type Page<T> = { rows: T[]; more: boolean; total?: number };
export type Proposal = {
  ticket: number;
  separate: boolean;
  title: string;
  artist: string;
  duration?: string;
  catalog?: string;
  tag?: string;
  prefix?: string;
  isrc?: string;
  path: string;
  kind?: string;
};
