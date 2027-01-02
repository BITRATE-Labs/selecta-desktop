import type { FriendClient } from "../../src/friend-vault";
import { cloudDesk, playBorrowed } from "./music";
import {
  type Account,
  approvedRequest,
  libraryRequest,
  signedIn,
} from "./vault-account";
import { friendAudio } from "./friend-transfer";

export function browserFriends(account: Account): FriendClient {
  const check = () => {
    if (signedIn() !== account) throw Error("Sign in to Selecta again.");
  };
  return {
    player: { formats: ["wav", "mp3", "flac"], maxBytes: 128 * 1024 * 1024 },
    room: (op, args) => libraryRequest(account, `friend-room-${op}`, args),
    request: (operation, args) => {
      if (operation === "tracks")
        throw Error("Check shared tracks in the desktop app.");
      return libraryRequest(account, `friend-${operation}`, args);
    },
    play: async (side, target, names) => {
      const file = await friendAudio(
        target,
        (args) => approvedRequest(account, "friend-play", args),
        check,
      );
      return playBorrowed(file, side, check, names);
    },
    discard: (id) => {
      void cloudDesk({ cmd: "borrowed_discard", id }).catch(() => {});
    },
  };
}
