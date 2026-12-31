import { useEffect, useState, useSyncExternalStore } from "react";
import { send, type Snapshot } from "./api";
import { contacts } from "./room-social-session";
import { profilesVersion, proveProfiles, watchProfiles } from "./dj-profiles";
import { savedName } from "./name-step";
import { djName } from "./shell-rules";
import { stageDjs } from "./stage-djs";
import { browserStage } from "./stage-live-adapter";
import {
  getVrdexProfile,
  showVrdexPictures,
  watchDjProfile,
} from "./vrdex-data";

const publish = (djs: ReturnType<typeof stageDjs>) => {
  if (browserStage) browserStage.djs = djs;
  else void send("visuals", { action: "djs", djs }).catch(() => {});
};

/** Tell a running Stage who is on it. A saved layout never holds a name. */
export function useStageDjs(s: Snapshot, running: boolean) {
  useSyncExternalStore(watchProfiles, profilesVersion);
  const [, refresh] = useState(0);
  useEffect(() => watchDjProfile(() => refresh((n) => n + 1)), []);
  const pictures = showVrdexPictures();
  const { request } = useSyncExternalStore(contacts.subscribe, contacts.get);
  const { room } = s;
  useEffect(() => {
    if (running && pictures) proveProfiles(room, request);
  }, [running, pictures, room, request]);
  const djs = running
    ? stageDjs(
        s,
        { name: djName(savedName()), profile: getVrdexProfile() },
        pictures,
      )
    : [];
  const key = JSON.stringify(djs);
  useEffect(() => {
    if (!running) return;
    publish(JSON.parse(key));
  }, [running, key]);
  useEffect(() => {
    if (running) return () => publish([]);
  }, [running]);
}
