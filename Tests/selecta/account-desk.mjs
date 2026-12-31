// Mock the Tauri boundary. No selected files, native host or remote website.
import playlist from "./playlist.json";

export const song = {
  id: "ab".repeat(32),
  title: "Example track",
  artist: "Fixture",
  path: "example.wav",
  seconds: 1,
  marks: {},
};
export const library = {
  songs: [song],
  demos: [],
  catalog: {
    selecta_links: { "mine-test": { source: "own", revision: 7, rows: [] } },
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
// The first sign-in leaves this out. The account window offers it then.
const withheld = "playlists:write";
let viewer = false;
let revision = 7;
const idle = { running: false, background: false, transfers: [] };
const proof = (globalThis.proof = {
  opened: 0,
  actions: [],
  allowing: [],
  approved: false,
  denyCopy: false,
  reviewed: [],
  kept: [],
  grants: [],
  invites: [],
  sent: [],
  unexpected: [],
});
Object.defineProperty(globalThis.navigator, "clipboard", {
  value: {
    async writeText(text) {
      if (text === "SYNTHETIC INVITE" && !proof.denyCopy) {
        proof.copiedInvite = true;
        return;
      }
      if (text !== "TEST ONLY") throw Error("Wrong sign-in code");
      if (proof.denyCopy) throw Error("Clipboard unavailable");
      await new Promise((resolve) => globalThis.setTimeout(resolve, 30));
      proof.actions.push("copy");
    },
  },
});
function unexpected(op) {
  proof.unexpected.push(op);
  throw Error("Unexpected operation " + op);
}
function readAccount() {
  if (!account.configured || account.scopes.includes(withheld)) return account;
  return (account = proof.allowed
    ? { ...account, scopes: [...account.scopes, withheld], more: [] }
    : { ...account, more: [withheld, "agent:chat"] });
}
function signIn(op, scopes) {
  switch (op) {
    case "account":
      return readAccount();
    case "session":
      return account;
    case "allow":
      proof.allowing.push(scopes);
      return null;
    case "sign_in":
      return (account = { ...signedOut, pending: { code: "TEST ONLY" } });
    case "open_page":
      proof.opened++;
      proof.actions.push("open");
      return null;
    case "cancel_sign_in":
    case "disconnect":
      return (account = signedOut);
    case "poll":
      if (!proof.approved) return account;
      return (account = {
        ...signedOut,
        configured: true,
        vault: true,
        member: "self",
        scopes: [
          "library:read",
          "vault:read",
          "vault:write",
          "playlists:read",
          ...(proof.allowed ? [withheld] : []),
        ],
      });
    default:
      return unexpected(op);
  }
}
const plan = {
  whole: false,
  paused: false,
  playlists: [],
  uploads: [],
  downloads: [],
};
function vault(req) {
  switch (req.op) {
    case "plan":
      if (req.edit) {
        Object.assign(plan, req.edit);
        if (req.edit.uploaded)
          plan.uploads = plan.uploads.filter(
            (id) => !req.edit.uploaded.includes(id),
          );
      }
      return globalThis.structuredClone(plan);
    case "stop":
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
      return {
        complete: true,
        folders: proof.kept.length
          ? [
              {
                name: "Vault",
                owner: null,
                entries: [
                  {
                    id: song.id,
                    entry: "e",
                    file: "f",
                    name: song.title,
                    size: 12345,
                    here: true,
                  },
                ],
              },
            ]
          : [],
      };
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
    case "friend_playlist_link":
      proof.invites.push([
        req.action,
        req.crateId,
        req.expectedRevision,
        req.member,
      ]);
      return req.action === "create"
        ? { url: "SYNTHETIC INVITE" }
        : { revoked: 1 };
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
      if (req.crateId === "invited")
        return {
          ...mine,
          id: "invited",
          revision: 1,
          items: [],
          targets: [],
          itemCount: 0,
        };
      return req.crateId === "own" ? mine : playlist;
    case "track":
      return null;
    default:
      return signIn(req.op, req.scopes);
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
    case "selecta_send": {
      proof.sent.push([req.member, req.key, req.items, req.crateId ?? null]);
      const link = { source: "invited", revision: 1, rows: [] };
      library.catalog.selecta_links[req.key] = link;
      return link;
    }
    case "selecta_vault":
      return vault(req);
    default:
      return unexpected(req.cmd);
  }
}
