import { grants, address, withdraw, type Grant } from "../share-contacts";
import { grantCopy, prepareCopy } from "../track-sharing";
import { type Desk, receipt, stale } from "./desk";
import { only, label, oneOf, requireThat, type Args } from "./input";
import { nameOf } from "./library";
import { References } from "./references";
import type { People } from "./people";
import type { Vault } from "./vault";
import type { Approval } from "./turn";

export function sharingTools(desk: Desk, people: People, vault: Vault) {
  const { account, dir, signal } = desk;
  const { member, valid, ask } = account;
  const ctx = { member, valid, signal };
  const sent = new References<Grant>("g");
  const cursors = new References<{ cursor: string; entry?: string }>("after");
  return async (a: Args, approve: Approval) => {
    const action = oneOf(a.action, ["list", "share", "revoke"] as const);
    requireThat(
      account.has("friends:read", "vault:read") &&
        (action === "list" || account.has("friends:write", "vault:write")),
      "Sign in with permission to manage friends and your Vault.",
    );
    if (action === "revoke") {
      only(a, "action grant");
      const g = sent.read(a.grant);
      await approve({
        kind: "delete",
        title: "Remove download access?",
        lines: [
          label(g.filename),
          address(g.displayName, g.memberId),
          "They can keep copies already downloaded.",
        ],
      });
      await withdraw(ask, g);
      return receipt(
        "Removed download access for " + label(g.displayName) + ".",
      );
    }
    const track = async () => {
      requireThat(
        (a.track != null) !== (a.file != null),
        "Choose one local track or one of your Vault files.",
      );
      const song = a.file != null ? vault.get(a.file).song : dir.track(a.track);
      const copy = await prepareCopy(ctx, song);
      return { song, copy };
    };
    if (action === "list") {
      only(a, "action track file after");
      let entry: string | undefined;
      let cursor: string | null = null;
      if (a.after != null) {
        requireThat(a.track == null && a.file == null);
        ({ cursor, entry } = cursors.read(a.after));
      } else if (a.track != null || a.file != null) {
        entry = (await track()).copy.entry;
        if (!entry) return { result: { rows: [], next: null } };
      }
      const view = await grants(ask, entry, cursor);
      return {
        result: {
          next: view.cursor
            ? cursors.show({ entry, cursor: view.cursor })
            : null,
          rows: view.page.map((g) => ({
            grant: sent.show(g),
            track: label(g.filename),
            recipient: label(g.displayName),
          })),
        },
      };
    }
    only(a, "action track file person");
    const to = await people.recipient(a.person);
    const { song, copy } = await track();
    await approve({
      kind: "share",
      title: copy.entry ? "Share a download?" : "Upload and share a download?",
      lines: [
        nameOf(song),
        address(to.displayName, to.memberId),
        ...(to.contact ? ["In this room as " + to.contact.name] : []),
        "The recipient can keep this file.",
      ],
    });
    const verify = () => {
      valid();
      const latest =
        a.file != null ? vault.get(a.file).song : dir.track(a.track);
      requireThat(
        latest.id === song.id && nameOf(latest) === nameOf(song),
        stale,
      );
    };
    verify();
    const result = await grantCopy(
      {
        ...ctx,
        ask,
        room: () => desk.read().s.room,
        beforeSend: async () => {
          verify();
          if (!copy.entry)
            requireThat(
              await account.access(),
              "Assistant access changed. No download was shared.",
            );
          verify();
        },
      },
      copy,
      to,
    );
    const grant = sent.show({
      ...result,
      memberId: to.memberId,
      displayName: to.displayName,
      filename: nameOf(song),
    });
    const summary =
      "Shared " + nameOf(song) + " with " + label(to.displayName) + ".";
    return { receipt: summary, result: { completed: summary, grant } };
  };
}
