import {
  readFriends,
  type Person,
  type Request,
  type Friends,
} from "../selecta-data";
import { refreshFriends } from "../friend-client";
import type { Friends as Playback, AccessChange } from "../friend-vault";
import {
  address,
  friendRecipient,
  identify,
  roomContacts,
  stillHere,
  type Contact,
  type Recipient,
} from "../share-contacts";
import {
  label,
  only,
  word,
  normalize,
  oneOf,
  requireThat,
  type Args,
} from "./input";
import { page } from "./library";
import { receipt, stale, type Desk } from "./desk";
import { References } from "./references";
import type { Approval } from "./turn";

type Known =
  | { kind: "friend"; person: Person }
  | { kind: "incoming" | "outgoing"; person: Request };
type Choice =
  | Known
  | { kind: "room"; contact: Contact }
  | { kind: "link"; recipient: Recipient };
const choices = (value: Friends): Known[] => [
  ...value.incoming.map((person) => ({ kind: "incoming" as const, person })),
  ...value.outgoing.map((person) => ({ kind: "outgoing" as const, person })),
  ...value.friends.map((person) => ({ kind: "friend" as const, person })),
];
function display(choice: Choice) {
  if (choice.kind === "room") return choice.contact.name;
  if (choice.kind === "link") return choice.recipient.displayName;
  return choice.person.name;
}
const modes = ["off", "matches", "browse", "default"] as const;
const describes = {
  off: "No friend playback",
  matches: "Play matching tracks from your Vault",
  browse: "Browse and play your available Vault tracks",
  default: "Use your default friend access",
};
export function peopleTools(desk: Desk, links: string[]) {
  const { account } = desk;
  const chosen = new References<Choice>("u");
  const requireFriends = (write = false) =>
    requireThat(
      account.has("friends:read") && (!write || account.has("friends:write")),
      "Sign in to Selecta with permission to " +
        (write ? "manage" : "read") +
        " friends.",
    );
  const read = async () => {
    requireFriends();
    const value = readFriends(await account.ask("friends"));
    requireThat(value.me.id === account.member, stale);
    return value;
  };
  async function list(a: Args) {
    only(a, "kind query offset limit");
    const kind = oneOf(a.kind ?? "all", [
      "all",
      "friend",
      "incoming",
      "outgoing",
      "room",
      "link",
    ] as const);
    const query = a.query == null ? "" : normalize(word(a.query));
    requireFriends();
    const pool: Choice[] = [];
    if (kind !== "link" && kind !== "room") pool.push(...choices(await read()));
    if (kind === "room" || kind === "all")
      for (const contact of roomContacts(desk.read().s.room))
        pool.push({ kind: "room", contact });
    if (kind === "link" || kind === "all")
      for (const link of links)
        pool.push({
          kind: "link",
          recipient: await identify(account.ask, account.member, link),
        });
    const found = page(
      pool.filter(
        (c) =>
          (kind === "all" || kind === c.kind) &&
          normalize(display(c)).includes(query),
      ),
      a,
    );
    return {
      result: {
        ...found,
        rows: found.rows.map((c) => ({
          person: chosen.show(c),
          name: label(display(c)),
          kind: c.kind,
        })),
      },
    };
  }
  async function ensureCurrent(c: Known) {
    const now = choices(await read());
    requireThat(
      now.some(
        (other) =>
          other.kind === c.kind &&
          other.person.id === c.person.id &&
          other.person.name === c.person.name &&
          (!("request" in c.person) ||
            ("request" in other.person &&
              other.person.request === c.person.request)),
      ),
      stale,
    );
  }
  async function resolve(c: Choice): Promise<Recipient> {
    if (c.kind === "link") return c.recipient;
    if (c.kind === "room") {
      requireThat(stillHere(desk.read().s.room, c.contact), stale);
      return identify(account.ask, account.member, c.contact);
    }
    requireThat(
      c.kind === "friend",
      "Choose a current friend, a DJ in the room or a pasted Selecta friend link.",
    );
    await ensureCurrent(c);
    return friendRecipient(c.person);
  }
  async function copyFriendLink(approve: Approval) {
    const { link } = await read();
    requireThat(link, "Create a friend link in your Selecta profile first.");
    await approve({
      kind: "change",
      title: "Copy your friend link?",
      lines: ["Replaces the clipboard on this computer."],
    });
    requireThat((await read()).link === link, stale);
    await navigator.clipboard.writeText(
      "https://trackselecta.com/friend/" + link,
    );
    return receipt("Copied your friend link.");
  }
  async function request(c: Choice, approve: Approval) {
    requireThat(
      c.kind === "room" || c.kind === "link",
      "Choose a DJ in the room or paste a Selecta friend link.",
    );
    const to = await resolve(c);
    requireThat(
      !to.state || to.state === "new",
      "Check your friends and pending requests first.",
    );
    await approve({
      kind: "change",
      title: "Send a friend request?",
      lines: [
        address(to.displayName, to.memberId),
        ...(to.contact ? ["In this room as " + to.contact.name] : []),
      ],
    });
    if (c.kind === "room") {
      requireThat(stillHere(desk.read().s.room, c.contact), stale);
      await account.ask("friend_room_request", {
        args: { card: c.contact.card, memberId: to.memberId },
      });
    } else {
      requireThat("code" in to.proof);
      await account.ask("friend_request", { code: to.proof.code });
    }
    void refreshFriends();
    return receipt("Sent a friend request to " + label(to.displayName) + ".");
  }
  async function manage(a: Args, approve: Approval) {
    requireFriends(true);
    only(a, "action person");
    const action = oneOf(a.action, [
      "request",
      "accept",
      "decline",
      "remove",
      "copy_link",
    ] as const);
    if (action === "copy_link") return copyFriendLink(approve);
    const c = chosen.read(a.person);
    if (action === "request") return request(c, approve);
    const removal = action === "remove";
    requireThat(c.kind === "friend" || c.kind === "incoming");
    requireThat(
      removal ? c.kind === "friend" : c.kind === "incoming",
      "Choose the matching friend or incoming request.",
    );
    await approve({
      kind: removal || action === "decline" ? "delete" : "change",
      title: removal
        ? "Remove friend?"
        : action === "accept"
          ? "Accept friend request?"
          : "Decline friend request?",
      lines: [
        address(c.person.name, c.person.id),
        ...(removal ? ["Direct track and playlist shares stay active."] : []),
      ],
    });
    await ensureCurrent(c);
    await account.ask(
      "friend_" + action,
      "request" in c.person
        ? { requestId: c.person.request }
        : { memberId: c.person.id },
    );
    void refreshFriends();
    return receipt(
      (removal
        ? "Removed friend "
        : action === "accept"
          ? "Accepted request from "
          : "Declined request from ") +
        label(display(c)) +
        ".",
    );
  }
  function friend(ref: unknown) {
    const c = chosen.read(ref);
    requireThat(c.kind === "friend", "Choose a current friend.");
    return c.person;
  }
  async function access(a: Args, approve: Approval) {
    only(a, "action person mode offset limit");
    const action = oneOf(a.action ?? "list", [
      "list",
      "set",
      "default",
      "stop",
    ] as const);
    requireFriends(action !== "list");
    requireThat(
      account.has("vault:read") &&
        (action === "list" || account.has("vault:write")),
      "Sign in with Vault access.",
    );
    const state = await account.ask<Playback>("friend_vault_state", {
      args: {},
    });
    if (action === "list") {
      const view = page(state.friends, a);
      return {
        result: {
          ...view,
          all: state.all,
          enabled: state.enabled,
          rows: view.rows.map((p) => ({
            person: chosen.show({
              kind: "friend",
              person: { id: p.memberId, name: p.displayName, about: "" },
            }),
            name: label(p.displayName),
            canPlay: p.mode,
            override: p.override,
            offers: p.incoming,
          })),
        },
      };
    }
    const who = action === "set" ? friend(a.person) : undefined;
    if (!who) requireThat(a.person == null);
    const mode = action === "stop" ? "off" : oneOf(a.mode, modes);
    let change: AccessChange;
    if (who)
      change = { memberId: who.id, mode: mode === "default" ? null : mode };
    else if (action === "stop") change = { stop: true };
    else {
      requireThat(mode !== "default");
      change = { all: mode };
    }
    await approve({
      kind: "change",
      title:
        action === "stop"
          ? "Stop all friend playback?"
          : "Change Vault playback?",
      lines: [
        who
          ? address(who.name, who.id)
          : action === "stop"
            ? "All friends, including exceptions"
            : "Default for all friends",
        describes[mode],
        "Direct download grants stay separate.",
      ],
    });
    await account.ask("friend_vault_set", {
      args: { expectedRevision: state.revision, change },
    });
    void refreshFriends();
    return receipt("Updated Vault playback access.");
  }
  return {
    list,
    manage,
    access,
    friend,
    recipient: (ref: unknown) => resolve(chosen.read(ref)),
  };
}
export type People = ReturnType<typeof peopleTools>;
