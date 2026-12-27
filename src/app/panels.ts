import { type Side } from "../api";

export type Panel =
  | "link-recording"
  | "quick-find"
  | "setup"
  | "xml"
  | "linked-libraries"
  | "folders"
  | "music"
  | "jumps"
  | `cues${Side}`
  | `edit${Side}`
  | "audio"
  | "master"
  | "phones"
  | "room"
  | "midi"
  | "mapping"
  | "takes"
  | "clip"
  | "help"
  | "text"
  | "headset"
  | "usage"
  | "usage-choice"
  | "diagnostics"
  | "updates"
  | "update-offer"
  | "whats-new"
  | "vrdex"
  | "beatport"
  | "selecta"
  | "";
export type ShowPanel = (panel: Panel) => void;
