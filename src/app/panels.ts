import { type Side } from "../api";

export type Panel =
  | "link-recording"
  | "quick-find"
  | "welcome"
  | "setup"
  | "features"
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
  | "shortcuts"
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
