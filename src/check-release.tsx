import { useVault } from "./vault-state";
import { useSyncExternalStore } from "react";
import { browserVault } from "./browser-music";
import { allowsResearch } from "./track-provenance";
import { send, complain, type Song } from "./api";
import { Icon } from "./icons";

export function useReleaseCopy(song: Song) {
  const { member } = useVault();
  const cloud = useSyncExternalStore(browserVault.subscribe, browserVault.read);
  const file = member ? song.vaultFile : cloud?.fileForReview(song.id);
  if (!file || !allowsResearch(song) || !/^[\w-]{1,128}$/.test(file)) return;
  return { file, member, read: cloud?.readSources };
}

/** Navigate by website file ID. The site asks before sending any credits
 * to a catalogue, and can review an entry without downloading its audio. */
export function CheckRelease({
  song,
  close,
}: {
  song: Song;
  close?: () => void;
}) {
  const copy = useReleaseCopy(song);
  if (!copy) return null;
  const { file, member } = copy;
  return (
    <button
      type="button"
      data-id="check-release"
      className="bare"
      data-hint="Review this copy on trackselecta.com before searching music catalogues"
      onClick={() => {
        close?.();
        if (!member) {
          window.open(
            "https://trackselecta.com/library/" + file + "?check=release",
            "_blank",
            "noopener,noreferrer",
          );
          return;
        }
        void send("selecta", {
          op: "release",
          file,
          member,
        }).catch(complain);
      }}
    >
      <Icon name="outbound" size={14} /> Check release…
    </button>
  );
}
