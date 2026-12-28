import { useVault } from "./vault-state";
import { send, complain, type Song } from "./api";
import { Icon } from "./icons";

/** Navigate by website file ID. The site asks before sending any credits
 * to a catalogue, and can review an entry without downloading its audio. */
export function CheckRelease({
  song,
  close,
}: {
  song: Song;
  close?: () => void;
}) {
  const { member } = useVault();
  if (
    !member ||
    !song.vaultFile ||
    song.privateTrack ||
    song.privateList ||
    song.inheritedLock
  )
    return null;
  return (
    <button
      type="button"
      data-id="check-release"
      className="bare"
      data-hint="Review this copy on trackselecta.com before searching music catalogues"
      onClick={() => {
        close?.();
        void send("selecta", {
          op: "release",
          file: song.vaultFile,
          member,
        }).catch(complain);
      }}
    >
      <Icon name="outbound" size={14} /> Check release…
    </button>
  );
}
