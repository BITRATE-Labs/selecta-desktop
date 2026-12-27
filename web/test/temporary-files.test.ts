import assert from "node:assert/strict";
import test from "node:test";
import { TemporaryFiles } from "../src/temporary-files.ts";

const file = (name: string) => new File([new Uint8Array(5)], name);

test("temporary track limits are shared but Vault and browser permissions are separate", async () => {
  const revoked: string[][] = [];
  const files = new TemporaryFiles((ids) => revoked.push(ids), 5);
  const visit = new AbortController();
  let downloads = 0;
  const desktop = {
    kind: "desktop" as const,
    signal: visit.signal,
    read: async () => {
      downloads++;
      return file("again");
    },
  };
  const cloud = {
    kind: "vault" as const,
    read: async () => file("vault again"),
  };
  files.remember("a", desktop, file("visit"));
  assert.equal(files.hasVault, false);
  assert.equal(files.fromVault("a"), undefined);
  files.remember("b", cloud, file("cloud"));
  assert.equal((await files.file("b", false))?.name, "cloud");
  assert.equal(await files.file("a", false), undefined);
  assert.equal(downloads, 0);
  assert.equal((await files.file("a", true))?.name, "again");
  assert.equal(downloads, 1);
  assert.equal(files.fromVault("b"), undefined);
  files.remember("b", { ...desktop }, file("same track"));
  visit.abort();
  assert.deepEqual(revoked, [["a"]]);
  assert.equal(await files.file("a", true), undefined);
  assert.equal((await files.file("b", true))?.name, "vault again");
  assert.ok(files.hasVault);
});

test("revocation while reading cannot reinsert bytes or remove a later visit", async () => {
  const files = new TemporaryFiles(() => {}, 5);
  const before = new AbortController(),
    after = new AbortController();
  let finish: (file: File) => void = () => {};
  files.remember(
    "a",
    {
      kind: "desktop",
      signal: before.signal,
      read: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
    file("first"),
  );
  files.remember(
    "b",
    { kind: "vault", read: async () => file("b") },
    file("b"),
  );
  const pending = files.file("a", true);
  files.remember(
    "a",
    { kind: "desktop", signal: after.signal, read: async () => file("second") },
    file("second"),
  );
  before.abort();
  finish(file("too late"));
  await assert.rejects(pending, /again/);
  assert.equal((await files.file("a", true))?.name, "second");
  assert.throws(() =>
    files.remember(
      "a",
      { kind: "desktop", signal: before.signal, read: async () => file("old") },
      file("old"),
    ),
  );
  after.abort();
  assert.equal(await files.file("a", true), undefined);
});
