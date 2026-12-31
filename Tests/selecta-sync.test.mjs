// Two computers, one account. The real sync against a small website and vault
// in memory. The Rust half and the website's own rules have their own tests,
// and website.rs runs the last test here with two real desks.
import { build } from "esbuild";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import process from "node:process";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

const stub = (code) => ({ contents: code, loader: "js", resolveDir: "src" });
const { outputFiles } = await build({
  stdin: {
    resolveDir: import.meta.dirname,
    contents: `export * from "../src/selecta-sync";
export { refreshFriends } from "../src/friend-client";
               export * as vault from "../src/vault-state";`,
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  define: { "import.meta.env": "{}" },
  plugins: [
    {
      name: "desk",
      setup(b) {
        b.onLoad({ filter: /src[\\/]api\.ts$/ }, () =>
          stub(`export const send = (cmd, req) => globalThis.desk(cmd, req);
            export function complain(error){throw error}
            export function onSettingsChanged(){}
            export function issue(error){throw error}`),
        );
        // Outside a window nothing subscribes. The test reads the state.
        b.onResolve({ filter: /^react$/ }, ({ importer }) =>
          importer.endsWith("selecta-sync.ts")
            ? { path: "state", namespace: "stub" }
            : importer.endsWith("vault-state.ts")
              ? { path: "vault", namespace: "stub" }
              : undefined,
        );
        b.onLoad({ filter: /./, namespace: "stub" }, ({ path }) =>
          stub(
            path === "vault"
              ? "export const useSyncExternalStore = (_, read) => read()"
              : "export const useSyncExternalStore = (_, read) => (globalThis.said = read)()",
          ),
        );
      },
    },
  ],
});
const { sync, useSync, hideProgress, vault, refreshFriends } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].text).toString("base64")
);
useSync();
const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, value),
};

const sha = (letter) => letter.charCodeAt(0).toString(16).repeat(32);
const letters = (ids) =>
  ids.map((id) => String.fromCharCode(parseInt(id.slice(0, 2), 16))).join("");
const list = (word) => [...word].map(sha);

function website() {
  return { crates: new Map(), vault: new Map(), count: 0 };
}
function computer(web, songs) {
  /** Uploads that fail with this reason, by track. */
  const refused = new Map();
  const catalog = {
    local: {},
    playlists: [],
    selecta_links: {},
    selecta_files: {},
    selecta_vault: [],
    private_tracks: [],
  };
  const here = new Map();
  const add = (letter, more) =>
    here.set(sha(letter), {
      id: sha(letter),
      title: letter,
      artist: "",
      path: letter + ".wav",
      ...more,
    });
  for (const letter of songs) add(letter);
  const writes = [];
  const shown = (crate) => ({
    id: crate.id,
    name: crate.name,
    revision: crate.revision,
    itemCount: crate.items.length,
    canEdit: true,
    items: crate.items.map((row, position) => ({ ...row, position })),
    targets: [...new Set(crate.items.map((row) => row.ref.fileId))].map(
      (fileId) => ({
        ref: { kind: "file", fileId },
        audioSha: "a".repeat(64),
        title: null,
        artist: null,
      }),
    ),
  });
  const look = () => {
    catalog.selecta_vault = [...web.vault.keys()];
    for (const id of web.vault.keys())
      catalog.selecta_files[id] = "file-" + letters([id]);
  };
  const idle = { running: false, background: false, transfers: [] };
  const answers = {
    "selecta/session": () => ({
      member: "test-member",
      scopes: [
        "library:read",
        "vault:read",
        "vault:write",
        "playlists:read",
        "playlists:write",
      ],
    }),
    library: () => ({ songs: [...here.values()], catalog }),
    "selecta_vault/list": () => {
      look();
      return {
        complete: true,
        folders: [
          {
            name: "Selecta",
            owner: null,
            entries: [...web.vault.keys()].map((id) => ({
              entry: "entry-" + letters([id]),
              name: letters([id]) + ".wav",
              size: 1,
              id,
              file: "file-" + letters([id]),
              here: here.has(id),
            })),
          },
        ],
      };
    },
    "selecta_vault/keep": ({ ids }) => {
      for (const id of ids) {
        assert.ok(here.has(id) && !catalog.private_tracks.includes(id));
        if (refused.has(id)) continue;
        web.vault.set(id, true);
        writes.push("keep " + letters([id]));
      }
      look();
      return {
        ...idle,
        transfers: ids.map((id) => ({
          key: id,
          name: letters([id]) + ".wav",
          step: refused.has(id) ? "failed" : "done",
          note: refused.get(id) ?? "",
        })),
      };
    },
    "selecta_vault/get": ({ entries }) => {
      for (const entry of entries) add(entry.at(-1));
      return {
        ...idle,
        transfers: entries.map((key) => ({ key, name: key, step: "done" })),
      };
    },
    "selecta/list": () => ({
      page: [...web.crates.values()].map(shown),
      isDone: true,
      continueCursor: "",
    }),
    "selecta/get": ({ crateId }) =>
      web.crates.has(crateId) ? shown(web.crates.get(crateId)) : null,
    "selecta/track": ({ fileId }) => ({
      file: { _id: fileId, audioSha: "a".repeat(64) },
      entry: { fileId, fileSha: sha(fileId.at(-1)) },
    }),
    selecta_apply: (v) => {
      let row = catalog.playlists.find((l) => l.name === v.name);
      if (row) assert.deepEqual(v.expected, row.ids);
      else {
        assert.equal(v.expected, undefined);
        catalog.playlists.push(
          (row = { key: "mine-" + ++web.count, name: v.name }),
        );
      }
      row.ids = v.ids;
      const { source, revision, rows } = v;
      catalog.selecta_links[row.key] = { source, revision, rows };
      return {};
    },
    selecta_send: (v) => {
      writes.push("send " + v.name);
      let crate = web.crates.get(v.crateId);
      if (crate) {
        if (crate.revision !== v.expectedRevision) return { conflict: true };
        // The website keeps the revision when nothing changed.
        const rows = (items) => JSON.stringify(items.map((i) => i.entryId));
        if (rows(crate.items) !== rows(v.items)) crate.revision++;
      } else {
        const id = "crate-" + ++web.count;
        web.crates.set(id, (crate = { id, revision: 0 }));
      }
      crate.name = v.name;
      crate.items = v.items.map((i) => ({
        entryId: i.entryId ?? "row-" + ++web.count,
        ref: i.ref,
      }));
      catalog.selecta_links[v.key] = {
        source: crate.id,
        revision: crate.revision,
        rows: crate.items.flatMap((row, i) =>
          v.items[i].id ? [[row.entryId, v.items[i].id]] : [],
        ),
      };
      return {};
    },
  };
  return {
    catalog,
    add,
    refused,
    answers,
    writes,
    here,
    make: (key, name, word) =>
      catalog.playlists.push({ key, name, ids: list(word) }),
    edit: (name, word) =>
      (catalog.playlists.find((l) => l.name === name).ids = list(word)),
    has: (name) =>
      letters(catalog.playlists.find((l) => l.name === name)?.ids ?? []),
    async sync(first, wrong = [], follow) {
      writes.length = 0;
      globalThis.desk = async (cmd, req = {}) => {
        const key = req.op ? cmd + "/" + req.op : cmd;
        assert.ok(answers[key], key);
        return globalThis.structuredClone(answers[key](req));
      };
      await sync(() => {}, first, follow);
      const { text, problems } = globalThis.said();
      assert.deepEqual(problems, wrong);
      return text;
    },
  };
}
const there = (web) =>
  [...web.crates.values()].map((c) =>
    c.items.map((i) => i.ref.fileId.at(-1)).join(""),
  );

test("a playlist goes to a new computer and changes come back", async () => {
  const web = website();
  const home = computer(web, "abd");
  home.add("p");
  home.catalog.private_tracks.push(sha("p"));
  home.make("k1", "Friday", "abpa");
  assert.equal(await home.sync(), "Up to date");
  assert.deepEqual(there(web), [], "nothing goes before it is chosen");
  assert.equal(await home.sync(["k1"]), "1 playlist updated on Selecta");
  assert.deepEqual(there(web), ["aba"]);
  assert.equal(home.has("Friday"), "abpa");

  const laptop = computer(web, "c");
  assert.equal(await laptop.sync(), "1 playlist updated here");
  assert.equal(laptop.has("Friday"), "aba");
  assert.equal(laptop.here.size, 3);
  for (const pc of [home, laptop]) {
    assert.equal(await pc.sync(), "Up to date");
    assert.deepEqual(pc.writes, []);
  }

  // Changed on the laptop, then on both.
  laptop.edit("Friday", "cab");
  assert.equal(await laptop.sync(), "1 playlist updated on Selecta");
  assert.deepEqual(laptop.writes, ["keep c", "send Friday"]);
  assert.equal(await home.sync(), "1 playlist updated here");
  assert.equal(home.has("Friday"), "cabp");
  assert.ok(home.here.has(sha("c")));
  home.edit("Friday", "cabpd");
  laptop.edit("Friday", "cb");
  await laptop.sync();
  await home.sync();
  assert.deepEqual(there(web), ["cbd"]);
  assert.equal(home.has("Friday"), "cbpd");
  await laptop.sync();
  assert.equal(laptop.has("Friday"), "cbd");

  // Deleted on one computer: it stays there and on the other.
  laptop.catalog.playlists = [];
  assert.equal(await laptop.sync(), "Up to date");
  assert.equal(laptop.catalog.playlists.length, 0);
  assert.deepEqual(there(web), ["cbd"]);
});

test("a track whose file is out of reach stays in its playlist", async () => {
  const web = website();
  const home = computer(web, "abc");
  home.make("k1", "Set", "abc");
  await home.sync(["k1"]);
  const laptop = computer(web, "");
  await laptop.sync();
  laptop.edit("Set", "cba");
  await laptop.sync();
  // The drive is unplugged and the vault no longer has it.
  home.add("b", { unavailable: "Offline" });
  web.vault.delete(sha("b"));
  await home.sync();
  assert.equal(home.has("Set"), "cba");
});

test("a linked playlist is sent and never rewritten", async () => {
  const web = website();
  const home = computer(web, "abc");
  home.catalog.linked = {
    items: {},
    lists: [{ key: "rk-list-1", name: "Rekordbox set", ids: list("ab") }],
  };
  await home.sync(["rk-list-1"]);
  assert.deepEqual(there(web), ["ab"]);
  const laptop = computer(web, "");
  await laptop.sync();
  laptop.edit("Rekordbox set", "ba");
  await laptop.sync();
  assert.equal(await home.sync(), "Up to date");
  assert.equal(letters(home.catalog.linked.lists[0].ids), "ab");
  home.catalog.linked.lists[0].ids = list("abc");
  await home.sync();
  assert.deepEqual(there(web)[0].split("").sort().join(""), "abc");
  // Rekordbox lists its own rows again while their drive is unplugged.
  const before = there(web);
  home.catalog.linked.lists[0].ids = ["rb:1", sha("b"), "rb:3"];
  await home.sync();
  assert.deepEqual(there(web), before);
  home.catalog.linked.lists[0].ids = list("bc");
  await home.sync();
  assert.deepEqual(there(web)[0].split("").sort().join(""), "bc");
});

test("two computers with the same library share one playlist", async () => {
  const web = website();
  const [home, laptop] = [computer(web, "abc"), computer(web, "abc")];
  for (const pc of [home, laptop]) {
    pc.catalog.private_tracks.push(sha("c"));
    pc.make("k1", "Friday", "abc");
    pc.catalog.linked = {
      items: {},
      lists: [{ key: "rk-list-1", name: "Rekordbox set", ids: list("ba") }],
    };
  }
  await home.sync(["k1", "rk-list-1"]);
  // Chosen on both, or simply synced on the second one.
  assert.equal(await laptop.sync(["rk-list-1"]), "Up to date");
  assert.equal(await laptop.sync(), "Up to date");
  assert.deepEqual(there(web), ["ab", "ba"]);
  assert.deepEqual(
    laptop.catalog.playlists.map((l) => l.name),
    ["Friday"],
  );
  laptop.edit("Friday", "bac");
  await laptop.sync();
  await home.sync();
  assert.equal(home.has("Friday"), "bca");
  // Another set with the same name is not that one.
  const other = computer(web, "xy");
  other.make("k1", "Friday", "xy");
  await other.sync();
  assert.equal(other.has("Friday"), "xy");
  assert.equal(other.has("Friday (Selecta)"), "ba");
});

test("one playlist that can’t go doesn’t hold up the others", async () => {
  const web = website();
  const home = computer(web, "abc");
  home.make("k1", "First", "ab");
  home.make("k2", "Second", "bc");
  const send = home.answers.selecta_send;
  home.answers.selecta_send = (v) => {
    if (v.name === "First") throw "Selecta declined this request (400).";
    return send(v);
  };
  const declined = "“First”: Selecta declined this request (400).";
  assert.equal(
    await home.sync(["k1", "k2"], [declined]),
    "1 playlist updated on Selecta",
  );
  assert.deepEqual(there(web), ["bc"]);
  assert.equal(await home.sync(["k1"], [declined]), "Not finished");
  // Without a connection the rest would only fail the same way.
  home.answers["selecta_vault/list"] = () => {
    throw "The service did not respond.";
  };
  assert.equal(
    await home.sync(["k1", "k2"], ["The service did not respond."]),
    "Not finished",
  );
});

test("Sync goes on with chosen playlists after an interruption", async () => {
  const web = website();
  const home = computer(web, "abc");
  home.make("k1", "First", "ab");
  home.make("k2", "Second", "bc");
  home.make("k3", "Not chosen", "a");
  const lists = home.answers["selecta/list"];
  const send = home.answers.selecta_send;
  // The connection goes after the first playlist.
  home.answers.selecta_send = (v) => {
    if (v.name === "First") return send(v);
    home.answers["selecta/list"] = () => {
      throw "The service did not respond.";
    };
    throw "The service did not respond.";
  };
  await home.sync(["k1", "k2"], ["The service did not respond."]);
  assert.deepEqual(there(web), ["ab"]);
  home.answers.selecta_send = send;
  home.answers["selecta/list"] = lists;
  assert.equal(await home.sync(), "1 playlist updated on Selecta");
  assert.deepEqual(there(web), ["ab", "bc"]);
  assert.equal(await home.sync(), "Up to date");
});

test("a playlist chosen during a sync goes with it", async () => {
  const web = website();
  const home = computer(web, "abc");
  home.make("k1", "First", "ab");
  const keep = home.answers["selecta_vault/keep"];
  home.answers["selecta_vault/keep"] = (v) => {
    // Someone right-clicks the next one, which is new as well.
    home.answers["selecta_vault/keep"] = keep;
    home.make("k2", "Second", "bc");
    void sync(() => {}, ["k2"]);
    return keep(v);
  };
  assert.equal(await home.sync(["k1"]), "2 playlists updated on Selecta");
  assert.deepEqual(there(web), ["ab", "bc"]);
});

test("a file that wasn’t kept is named after the last playlist", async () => {
  const web = website();
  const home = computer(web, "abcd");
  home.make("k1", "First", "ab");
  home.make("k2", "Second", "c");
  home.refused.set(sha("a"), "This file changed on disk");
  await home.sync(["k1", "k2"], ["a.wav: This file changed on disk"]);
  assert.deepEqual(there(web), ["b", "c"]);
  home.refused.set(sha("d"), "This file changed on disk");
  home.make("k3", "Third", "ad");
  await home.sync(["k3"], ["2 files: This file changed on disk"]);
  home.refused.clear();
  await home.sync();
  assert.deepEqual(there(web), ["ab", "c"]);
});

test("a playlist deleted on Selecta can be kept again", async () => {
  const web = website();
  const home = computer(web, "ab");
  home.make("k1", "Set", "ab");
  await home.sync(["k1"]);
  web.crates.clear();
  assert.equal(await home.sync(), "Up to date");
  assert.deepEqual(there(web), []);
  assert.equal(await home.sync(["k1"]), "1 playlist updated on Selecta");
  assert.deepEqual(there(web), ["ab"]);
  assert.equal(home.has("Set"), "ab");
});

test("following playlists never publishes to a different account or recreates a removed playlist", async () => {
  const web = website(),
    pc = computer(web, "abc");
  pc.make("k1", "One", "ab");
  pc.make("k2", "Two", "ca");
  const controller = new globalThis.AbortController();
  const follow = {
    member: pc.answers["selecta/session"]().member,
    signal: controller.signal,
  };
  await assert.rejects(
    pc.sync(["k1"], [], { ...follow, member: "other" }),
    /account changed/,
  );
  assert.equal(web.vault.size, 0);
  // Whoever started it has just listed the Vault.
  const look = pc.answers["selecta_vault/list"];
  delete pc.answers["selecta_vault/list"];
  await pc.sync(["k1", "k2"], [], { ...follow, folders: [] });
  pc.answers["selecta_vault/list"] = look;
  assert.deepEqual(there(web), ["ab", "ca"]);
  assert.equal(web.vault.size, 3);
  web.crates.clear();
  await pc.sync(["k1", "k2"], [], follow);
  assert.equal(web.crates.size, 0);
  controller.abort();
  await assert.rejects(
    pc.sync(["k1"], [], follow),
    (e) => e.name === "AbortError",
  );
});

test("a new computer says what it couldn’t get", async () => {
  const web = website();
  const home = computer(web, "abc");
  home.make("k1", "Set", "abc");
  await home.sync(["k1"]);
  web.vault.delete(sha("b"));
  const laptop = computer(web, "");
  const text = "1 playlist updated here · 1 track missing";
  assert.equal(await laptop.sync(), text);
  assert.equal(laptop.has("Set"), "ac");
  assert.equal(await laptop.sync(), "Up to date · 1 track missing");
  web.vault.delete(sha("a"));
  web.vault.delete(sha("c"));
  assert.equal(await computer(web, "").sync(), "Up to date · 3 tracks missing");
});

test("declining playlist edits stops Sync before a single file leaves", async () => {
  const web = website();
  const pc = computer(web, "ab");
  pc.make("locked", "Set", "ab");
  pc.answers["selecta/session"] = () => ({
    member: "partial",
    scopes: ["library:read", "vault:write", "vault:read", "playlists:read"],
  });
  await pc.sync(
    ["locked"],
    ["To sync, open Selecta and allow library, Vault and playlist access."],
  );
  assert.equal(web.vault.size, 0);
  assert.equal(web.crates.size, 0);
  // The same refusal shows again after its message was closed.
  hideProgress(false);
  await pc.sync(
    ["locked"],
    ["To sync, open Selecta and allow library, Vault and playlist access."],
  );
  assert.equal(globalThis.said().hidden, undefined);
});

test("a pending selection belongs only to the account that queued it", async () => {
  const web = website();
  const pc = computer(web, "ab");
  pc.make("queued", "Set", "ab");
  const account = pc.answers["selecta/session"];
  const list = pc.answers["selecta_vault/list"];
  pc.answers["selecta/session"] = () => ({ ...account(), member: "first" });
  pc.answers["selecta_vault/list"] = () => {
    throw "offline";
  };
  await pc.sync(["queued"], ["offline"]);
  pc.answers["selecta_vault/list"] = list;
  pc.answers["selecta/session"] = () => ({ ...account(), member: "second" });
  await pc.sync();
  assert.equal(web.vault.size, 0);
  pc.answers["selecta/session"] = () => ({ ...account(), member: "first" });
  await pc.sync();
  assert.deepEqual(there(web), ["ab"]);
});

test("gaining and losing friend access on one account preserves the local transfer pause", async (t) => {
  const pc = computer(website(), "ab");
  const session = {
    configured: true,
    vault: true,
    member: "session-test",
    scopes: pc.answers["selecta/session"]().scopes,
  };
  let reads = 0;
  pc.answers["selecta/session"] = () => session;
  pc.answers["selecta_vault/plan"] = () => ({
    paused: true,
    whole: false,
    uploads: [],
    downloads: [],
    playlists: [],
  });
  pc.answers["selecta_vault/hold_sync"] = () => {};
  pc.answers["selecta_vault/stop"] = () => {};
  pc.answers["selecta/friend_vault_state"] = () => {
    reads++;
    return { enabled: false, friends: [] };
  };
  globalThis.window = new globalThis.EventTarget();
  await pc.sync();
  const close = vault.startVault();
  t.after(async () => {
    await vault.setVaultPaused(false);
    close();
    delete globalThis.window;
  });
  await nextTurn();
  await vault.setVaultPaused(true);
  const read = [...session.scopes, "friends:read"];
  vault.vaultAccount({ ...session, scopes: read });
  assert.equal(reads, 1);
  assert.equal(vault.useShareMember(), undefined);
  vault.vaultAccount(session);
  await refreshFriends();
  assert.equal(reads, 1);
  vault.vaultAccount({ ...session, scopes: [...read, "friends:write"] });
  assert.equal(vault.useShareMember(), session.member);
  vault.vaultAccount({ ...session, scopes: read });
  assert.equal(vault.useShareMember(), undefined);
  assert.equal(vault.useVault().sessionPaused, true);
});

test("Only a confirmed signed-out desktop can offer sign-in for a track", async (t) => {
  const pc = computer(website(), "ab");
  await pc.sync();
  t.after(() => vault.vaultAccount({ configured: false, lab: true }));
  const guest = { configured: false, lab: false, vault: false };
  for (const state of [
    { ...guest, lab: true },
    { ...guest, revoked: true },
    { ...guest, member: "stale" },
    { ...guest, configured: true },
    {},
  ]) {
    vault.vaultAccount(guest);
    assert.equal(vault.useShareMember(), null);
    vault.vaultAccount(state);
    assert.equal(vault.useShareMember(), undefined);
  }
});
test("a temporary pause survives recording review but never follows a different account", async (t) => {
  const pc = computer(website(), "ab");
  pc.make("one", "Opening", "a");
  pc.make("two", "Closing", "b");
  const session = pc.answers["selecta/session"]();
  pc.answers["selecta/session"] = () => ({
    ...session,
    configured: true,
    vault: true,
    member: "session-test",
  });
  let refused = false;
  const holds = [];
  pc.answers["selecta_vault/plan"] = ({ edit }) => {
    assert.equal(edit, undefined);
    return {
      paused: true,
      whole: true,
      uploads: [],
      downloads: [],
      playlists: [],
    };
  };
  pc.answers["selecta_vault/hold_sync"] = ({ paused }) => {
    if (refused) throw Error("Hold refused");
    holds.push(paused);
  };
  pc.answers["selecta_vault/stop"] = () => {};
  globalThis.window = new globalThis.EventTarget();
  await pc.sync();
  let close = vault.startVault();
  t.after(() => {
    close();
    delete globalThis.window;
  });
  await nextTurn();
  refused = true;
  await assert.rejects(vault.setVaultPaused(true), /Hold refused/);
  assert.equal(vault.useVault().sessionPaused, false);
  refused = false;
  await vault.setVaultPaused(true);
  const sending = pc.sync(["one"]);
  await nextTurn();
  assert.deepEqual(pc.writes, []);
  close();
  assert.equal(vault.useVault().member, undefined);
  close = vault.startVault();
  await nextTurn();
  assert.equal(vault.useVault().sessionPaused, true);
  refused = true;
  await assert.rejects(vault.setVaultPaused(false), /Hold refused/);
  assert.equal(vault.useVault().sessionPaused, true);
  assert.deepEqual(pc.writes, []);
  refused = false;
  await vault.setVaultPaused(false);
  await sending;
  assert.deepEqual(pc.writes, ["keep a", "send Opening"]);
  assert.equal(vault.useVault().plan.paused, true);
  await vault.setVaultPaused(true);
  const pending = pc.sync(["two"]);
  await nextTurn();
  vault.vaultAccount({ ...pc.answers["selecta/session"](), member: "other" });
  await pending;
  assert.deepEqual(pc.writes, []);
  assert.equal(vault.useVault().sessionPaused, false);
  assert.deepEqual(holds, [true, false, true]);
});

test("a dismissed track also leaves the files waiting to download", async (t) => {
  const pc = computer(website(), "a");
  const session = pc.answers["selecta/session"]();
  const plan = {
    paused: true,
    whole: false,
    uploads: [],
    downloads: ["kept", "gone"],
    playlists: [],
  };
  const edits = [];
  pc.answers["selecta_vault/plan"] = ({ edit }) => {
    if (edit) {
      edits.push(edit);
      plan.downloads = plan.downloads.filter(
        (entry) => !edit.downloaded.includes(entry),
      );
    }
    return plan;
  };
  const row = (entry, letter) => ({
    entry,
    name: letter + ".wav",
    size: 1,
    id: sha(letter),
    file: "file-" + letter,
    share: "share-" + entry,
  });
  pc.answers["selecta_vault/list"] = () => ({
    complete: true,
    folders: [
      {
        name: "Shared tracks",
        owner: "Friend",
        entries: [row("kept", "b"), row("gone", "c"), row("unasked", "d")],
      },
    ],
  });
  pc.answers["selecta/friend_track_dismiss"] = () => ({ removed: true });
  await pc.sync();
  t.after(() => vault.vaultAccount({ configured: false, lab: true }));
  vault.vaultAccount({
    ...session,
    configured: true,
    vault: true,
    member: "dismissing",
  });
  await vault.refreshVault();
  await vault.dismissShare("share-unasked");
  assert.deepEqual(edits, []);
  await vault.dismissShare("share-gone");
  assert.deepEqual(edits, [{ downloaded: ["gone"] }]);
  assert.deepEqual(vault.useVault().plan.downloads, ["kept"]);
});

const desks = process.env.SELECTA_DESKS;
test(
  "two real desks and the website's own routes",
  { skip: desks !== "pipes" },
  async (t) => {
    const { createInterface } = await import("node:readline");
    const input = createInterface({ input: process.stdin });
    t.after(() => {
      input.close();
      process.stdin.unref();
    });
    const lines = input[Symbol.asyncIterator]();
    const pc = (n) => {
      const ask = async (cmd, req = {}) => {
        const body = JSON.stringify({ cmd, ...req });
        process.stdout.write("@desk " + n + " " + body + "\n");
        const answer = JSON.parse((await lines.next()).value);
        if ("error" in answer) throw answer.error;
        return answer.ok;
      };
      const read = async () => {
        const { songs, catalog } = await ask("library");
        const titles = new Map(songs.map((s) => [s.id, s.title]));
        return catalog.playlists.map((l) => [
          l.name,
          ...l.ids.map((id) => titles.get(id)),
        ]);
      };
      return {
        ask,
        read,
        async sync(first) {
          globalThis.desk = ask;
          await sync(() => {}, first);
          const { text, problems } = globalThis.said();
          assert.deepEqual(problems, []);
          return text;
        },
      };
    };
    const [home, laptop] = [pc("0"), pc("1")];
    const before = await home.read();
    assert.deepEqual(before, [["Friday", "Rain", "Demo", "Fog", "Rain"]]);
    const [list] = (await home.ask("library")).catalog.playlists;
    assert.equal(await home.sync([list.key]), "1 playlist updated on Selecta");
    assert.equal(await laptop.sync(), "1 playlist updated here");
    const [there] = (await laptop.ask("library")).catalog.playlists;
    assert.deepEqual(await laptop.read(), [["Friday", "Rain", "Fog", "Rain"]]);
    for (const one of [home, laptop])
      assert.equal(await one.sync(), "Up to date");

    const { songs } = await laptop.ask("library");
    const id = (title) => songs.find((s) => s.title === title).id;
    await laptop.ask("playlist", {
      action: "replace",
      key: there.key,
      ids: [id("Laptop"), id("Fog"), id("Rain")],
    });
    assert.equal(await laptop.sync(), "1 playlist updated on Selecta");
    assert.equal(await home.sync(), "1 playlist updated here");
    const [row] = await home.read();
    assert.deepEqual(
      row.filter((t) => t !== "Demo"),
      ["Friday", "Laptop", "Fog", "Rain"],
    );
    assert.ok(row.includes("Demo"), "the private track stays");

    // The same playlist made on both computers is one on Selecta.
    for (const one of [home, laptop])
      await one.ask("playlist", {
        action: "create",
        name: "Twin",
        ids: [id("Fog"), id("Rain")],
      });
    const twin = (await home.ask("library")).catalog.playlists.find(
      (l) => l.name === "Twin",
    );
    assert.equal(await home.sync([twin.key]), "1 playlist updated on Selecta");
    assert.equal(await laptop.sync(), "Up to date");
    const names = (await laptop.read()).map(([name]) => name);
    assert.deepEqual(names.sort(), ["Friday", "Twin"]);
  },
);
