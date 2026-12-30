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
    room: (op, args) => libraryRequest(account, `friend-room-${op}`, args),
    request: (operation, args) => {
      if (operation === "refresh")
        throw Error("Check shared tracks in the desktop app.");
      return libraryRequest(account, `friend-${operation}`, args);
    },
    play: async (side, target) => {
      const file = await friendAudio(
        target,
        (args) => approvedRequest(account, "friend-play", args),
        check,
      );
      return playBorrowed(file, side, check);
    },
    discard: (id) => {
      void cloudDesk({ cmd: "borrowed_discard", id }).catch(() => {});
    },
  };
}
