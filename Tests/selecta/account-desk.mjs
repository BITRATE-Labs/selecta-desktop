// Mock the Tauri boundary. No selected files, native host or remote website.
import playlist from "./playlist.json";

export const song = {
  id: "ab".repeat(32),
  title: "Example track",
  artist: "Fixture",
  path: "example.wav",
  seconds: 1,
};
export const library = {
  songs: [song],
  demos: [],
  catalog: {
    playlists: [
      {
        key: "mine-test",
        name: "Example set",
        ids: [song.id],
        rows: ["repeat-1"],
        folder: [],
      },
    ],
    local: {},
  },
};
const other = { memberId: "demo-friend", displayName: "Friend example" };
let contacts = {
  me: { memberId: "self", displayName: "Owner" },
  link: null,
  friends: [],
  incoming: [{ ...other, requestId: "req" }],
  outgoing: [],
};
const signedOut = {
  configured: false,
  lab: false,
  vault: false,
  stays: false,
  pending: null,
};
let account = signedOut;
let viewer = false;
let revision = 7;
const idle = { running: false, paused: false, transfers: [] };
const proof = (globalThis.proof = {
  opened: 0,
  reviewed: [],
  kept: [],
  grants: [],
  unexpected: [],
});
function unexpected(op) {
  proof.unexpected.push(op);
  throw Error("Unexpected operation " + op);
}
function signIn(op) {
  switch (op) {
    case "account":
    case "session":
      return account;
    case "sign_in":
      return (account = { ...signedOut, pending: { code: "TEST ONLY" } });
    case "open_page":
      proof.opened++;
      return null;
    case "cancel_sign_in":
    case "disconnect":
      return (account = signedOut);
    case "poll":
      return (account = {
        ...signedOut,
        configured: true,
        vault: true,
        member: "self",
      });
    default:
      return unexpected(op);
  }
}
function vault(req) {
  switch (req.op) {
    case "status":
      return idle;
    case "review":
      proof.reviewed.push(req.ids);
      return {
        skipped: [],
        ready: [{ id: song.id, name: song.title, size: 12345 }],
      };
    case "keep":
      proof.kept.push(req.ids);
      return idle;
    case "list":
      return { complete: true, folders: [] };
    default:
      return unexpected(req.op);
  }
}
function people(req) {
  switch (req.op) {
    case "friends":
      return contacts;
    case "friend_accept":
      return (contacts = { ...contacts, friends: [other], incoming: [] });
    case "friend_viewers":
      return {
        page: viewer ? [{ ...other, role: "viewer" }] : [],
        isDone: true,
      };
    case "friend_grant":
      proof.grants.push([
        req.share,
        req.memberId,
        req.expectedRevision,
        req.member,
      ]);
      viewer = req.share;
      return ++revision;
    default:
      return unexpected(req.op);
  }
}
function selecta(req) {
  if (req.op.startsWith("friend")) return people(req);
  const mine = {
    ...playlist,
    id: "own",
    ownerId: "self",
    name: "My playlist",
    revision,
    canManage: true,
  };
  switch (req.op) {
    case "list":
      return {
        page:
          req.kind === "owned"
            ? [mine]
            : [
                {
                  ...playlist,
                  id: "unrelated",
                  ownerId: "other",
                  name: "Someone else",
                },
                playlist,
              ],
        isDone: true,
      };
    case "get":
      return req.crateId === "own" ? mine : playlist;
    case "track":
      return null;
    default:
      return signIn(req.op);
  }
}
export async function invoke(command, { req, action } = {}) {
  if (command === "caption" && action === "maximized") return false;
  if (command !== "request") return unexpected(command);
  switch (req.cmd) {
    case "library":
      return library;
    case "selecta":
      return selecta(req);
    case "selecta_vault":
      return vault(req);
    default:
      return unexpected(req.cmd);
  }
}
