import assert from "node:assert/strict";
import test from "node:test";
import {
  CloudPlaylists,
  type Ask,
  type DeskList,
} from "../src/cloud-playlists.ts";
import { CloudPreparation } from "../src/cloud-preparation.ts";
import { CloudError, type libraryRequest } from "../src/vault-account.ts";
import { friendAudio } from "../src/friend-transfer.ts";

const account = { name: "Fixture", write: true, sync: "edit" } as const;
const fileSha = "a".repeat(64);
const files = new Map([
  [
    fileSha,
    {
      entryId: "entry",
      fileId: "source",
      fileSha,
      filename: "Test.wav",
      sizeBytes: 12,
    },
  ],
]);
const local: DeskList = {
  key: "mine-cloud-fixture",
  name: "Fixture",
  ids: [fileSha, fileSha],
  rows: ["one", "two"],
  folder: [],
};
const ref = { kind: "file", fileId: "source" };
const server = (name = local.name, revision = 1) => ({
  id: "playlist",
  revision,
  itemCount: 2,
  name,
  canManage: true,
  targets: [{ ref, title: "Example" }],
  items: [
    { entryId: "first", position: 0, ref },
    { entryId: "second", position: 1, ref },
  ],
});
function send(
  call: (action: string, input: Record<string, unknown>) => unknown,
) {
  return (async (_: unknown, action: string, body: Record<string, unknown>) =>
    call(action, body)) as typeof libraryRequest;
}
const ask = (async () => true) as Ask;
test("retry a lost create reply under the same ID, and keep a newer edit queued", async () => {
  const requests: unknown[] = [];
  const cloud = new CloudPlaylists(
    account,
    ask,
    send((action, args) => {
      requests.push([action, args]);
      if (action === "create") {
        if (requests.length === 1) throw Error("offline");
        return "playlist";
      }
      if (action === "playlist")
        return requests.length < 5 ? server() : server("Updated", 2);
      if (action === "edit") {
        assert.deepEqual(args.items, [
          { entryId: "first", ref },
          { entryId: "second", ref },
        ]);
        return;
      }
      assert.fail(action);
    }),
  );
  cloud.index(files);
  cloud.collect([{ key: local.key, list: local }]);
  await assert.rejects(cloud.flush(), /offline/);
  assert(cloud.busy);
  cloud.collect([{ key: local.key, list: { ...local, name: "Updated" } }]);
  await cloud.flush();
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests.length, 5);
  assert(!cloud.busy);
  assert.equal(cloud.count, 1);
});
test("a saved conflict copy survives an interrupted read and a deletion elsewhere without a second copy", async () => {
  let create = 0,
    gets = 0;
  const changes: object[] = [];
  const cloud = new CloudPlaylists(
    account,
    (async (req: object) => {
      changes.push(req);
      return true;
    }) as Ask,
    send((action) => {
      if (action === "create") return ++create === 1 ? "playlist" : "other";
      if (action === "edit") throw new CloudError(409, "revision");
      if (action === "playlist") {
        gets++;
        if (gets === 1) return server();
        if (gets === 2) return server("Another edit", 2);
        if (gets === 3) throw Error("offline");
        throw new CloudError(404, "deleted elsewhere");
      }
      assert.fail(action);
    }),
  );
  cloud.index(files);
  cloud.collect([{ key: local.key, list: local }]);
  await cloud.flush();
  const draft = { ...local, name: "My edit" };
  cloud.collect([{ key: local.key, list: draft }]);
  await cloud.flush();
  assert.equal(cloud.blocked.length, 1);
  await assert.rejects(cloud.resolveConflict(local.key, true), /offline/);
  assert(cloud.busy);
  await cloud.resolveConflict(local.key, true);
  assert.equal(create, 2);
  assert(!cloud.busy);
  assert.deepEqual(changes, [
    {
      cmd: "cloud",
      action: "replace",
      key: local.key,
      list: null,
      expected: draft,
      labels: {},
    },
  ]);
});
test("a delayed cue read cannot roll a new edit back or block loading the audio", async () => {
  const slow = Promise.withResolvers<unknown>();
  let applied = 0;
  let reads = 0;
  const report: unknown[] = [];
  const saved = (revision: number) => [
    { fileSha, preparation: { revision }, revision },
  ];
  const timing = new CloudPreparation(
    account,
    (async (req: Record<string, unknown>) => {
      if (req.action === "prepared") return { grid: 0 };
      applied++;
      return true;
    }) as Ask,
    send(() => (++reads === 1 ? slow.promise : saved(2))),
  );
  timing.index(files);
  const first = timing.loading(fileSha, (e) => report.push(e))!;
  const second = timing.loading(fileSha, (e) => report.push(e))!;
  await second(3000);
  assert.equal(applied, 1);
  slow.resolve(saved(1));
  await first(3000);
  assert.equal(applied, 1);
  assert.deepEqual(report, []);
  const unanswered = new CloudPreparation(
    account,
    ask,
    send(() => new Promise(() => {})),
  );
  unanswered.index(files);
  await unanswered.loading(fileSha, (e) => report.push(e))!(3000);
  assert.match(String(report[0]), /too long/);
});
test("unavailable or revoked audio is discarded before a file reaches the decoder", async () => {
  const target = { ownerId: "owner", copyId: "copy" };
  const part = (next: string, bytes: number) =>
    new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Selecta-Format": "wav",
        "X-Selecta-Size": "6",
        "X-Selecta-Next": next,
      },
    });
  let calls = 0;
  const revoked = async () =>
    ++calls === 1 ? part("4", 4) : new Response(null, { status: 404 });
  const check = () => {};
  await assert.rejects(friendAudio(target, revoked, check), /changed/);
  assert.equal(calls, 2);
  await assert.rejects(
    friendAudio(target, async () => part("0", 4), check),
    /changed/,
  );
  await assert.rejects(
    friendAudio(target, async () => part("7", 4), check),
    /changed/,
  );
  let active = true;
  await assert.rejects(
    friendAudio(
      target,
      async () => {
        active = false;
        return part("0", 6);
      },
      () => {
        if (!active) throw Error("signed out");
      },
    ),
    /signed out/,
  );
  const ok = await friendAudio(
    target,
    async ({ index }) => (index === 0 ? part("4", 4) : part("0", 2)),
    check,
  );
  assert.equal(ok.size, 6);
  assert.equal(ok.name, "Friend.wav");
});
