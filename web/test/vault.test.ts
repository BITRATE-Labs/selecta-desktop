import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import {
  checkFile,
  download,
  list,
  owned,
  upload,
} from "../src/vault-account.ts";
import { pinnedVaultWorker } from "../vault-artifact.mjs";
import proxy from "../worker.mjs";

const site = "https://selecta.basicbit.net";
const hash = "b".repeat(64);
const env = {
  SELECTA_VAULT_SESSION: randomBytes(32).toString("hex"),
  SELECTA_VAULT_SHA256: hash,
};
const tab = randomBytes(16).toString("hex");
const readOnly = { name: "Test", write: false };
const request = (
  path: string,
  data: object = {},
  headers: Record<string, string> = {},
) => {
  const body = JSON.stringify(data);
  return new Request(site + "/api/vault/" + path, {
    method: "POST",
    headers: {
      origin: site,
      "x-selecta-tab": tab,
      "content-type": "application/json",
      "content-length": String(body.length),
      ...headers,
    },
    body,
  });
};

test("Vault lists only the member's own folders and available files", async () => {
  const mine = { folderId: "mine", name: "Mine", owner: null };
  const shared = { folderId: "shared", name: "Shared", owner: "Guest" };
  const track = {
    entryId: "id",
    filename: "test.flac",
    fileSha: hash,
    sizeBytes: 44,
  };
  const page = owned({
    folders: [mine, shared],
    entries: [track, { ...track, fileSha: "" }, { ...track, sizeBytes: 0 }],
    nextFolderCursor: "cursor",
  });
  assert.deepEqual(page, {
    folders: [mine],
    entries: [track],
    nextFolderCursor: "cursor",
  });
  await assert.rejects(list(readOnly, shared), /your Vault/);
  await assert.rejects(download(readOnly, track), /Sign in/);
  await assert.rejects(
    upload(readOnly, new File(["x"], "test.wav")),
    /Upload audio/,
  );
});

test("File bounds apply before starting a transfer", () => {
  for (const type of ["WAV", "wave", "Mp3", "flac"])
    checkFile("track." + type, 128 * 1024 * 1024);
  assert.throws(() => checkFile("track.wav", 128 * 1024 * 1024 + 1), /128 MB/);
  for (const n of [-1, 0, NaN, Infinity, 1.3])
    assert.throws(() => checkFile("track.flac", n));
  assert.throws(() => checkFile("track.flac.txt", 8));
});

test("The browser proxy rejects foreign origins, oversized messages and unpublished routes before any service call", async (t) => {
  const get = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected service call");
  });
  const blocked = async (req: Request, status: number) => {
    const r = await proxy.fetch(req, env);
    assert.equal(r.status, status);
    assert.equal(r.headers.get("cache-control"), "no-store");
  };
  await blocked(request("upload"), 404);
  await blocked(request("private?url=other"), 404);
  await blocked(request("list"), 401);
  await blocked(
    request("list", {}, { origin: "https://invalid.example" }),
    403,
  );
  await blocked(request("list", {}, { "content-type": "text/plain" }), 403);
  await blocked(
    request("private", {}, { "content-length": String(256 * 1024 + 1) }),
    413,
  );
  await blocked(
    request("connect", { keyHash: [hash], prefix: "sk_" + "x".repeat(8) }),
    400,
  );
  await blocked(
    request("connect", {}, { authorization: "Bearer invalid" }),
    401,
  );
  assert.equal(get.mock.callCount(), 0);
});

test("A disabled Worker never attempts sign-in, even with a valid tab", async (t) => {
  const get = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected network call");
  });
  for (const bindings of [
    {},
    { SELECTA_VAULT_SHA256: hash },
    { SELECTA_VAULT_SESSION: env.SELECTA_VAULT_SESSION },
  ]) {
    const r = await proxy.fetch(
      request("connect", { upload: false }),
      bindings,
    );
    assert.equal(r.status, 503);
  }
  assert.equal(get.mock.callCount(), 0);
});

test("Approval and file access need a sealed cookie and its own tab, with no account credential in the page", async (t) => {
  const device = "sk_" + "x".repeat(40);
  const get = t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const headers = new Headers(init.headers);
      assert.equal(headers.get("cookie"), null);
      assert.equal(headers.get("x-selecta-tab"), null);
      if (path === "/api/mcp/connect") {
        assert.equal(headers.get("authorization"), null);
        const sent = JSON.parse(String(init.body));
        return Response.json({
          userCode: "ABCD-1234",
          deviceCode: device,
          token: "sealed.request",
          scopes: sent.scopes,
          convexUrl: "https://upbeat-cormorant-912.convex.cloud",
        });
      }
      if (path === "/api/key/login/status") {
        assert.equal(headers.get("authorization"), "Bearer " + device);
        return Response.json({ status: "approved" });
      }
      const key = headers.get("authorization")?.slice(7) ?? "";
      assert.equal(
        createHash("sha256")
          .update("selecta/api-key/1 " + key)
          .digest("hex"),
        JSON.parse(String(get.mock.calls[0].arguments[1]?.body)).keyHash,
      );
      if (path === "/api/key/context")
        return Response.json({
          memberId: "owner",
          displayName: "Owner",
          scopes: ["vault:read"],
        });
      return Response.json({});
    },
  );
  const send = (path: string, cookie = "", id = tab) =>
    proxy.fetch(request(path, {}, { cookie, "x-selecta-tab": id }), env);
  const session = (r: Response) => {
    const raw = r.headers.get("set-cookie") || "";
    assert.match(raw, /; HttpOnly; Secure; SameSite=Strict; Path=\//);
    assert(!raw.includes(device));
    return raw.split(";")[0];
  };
  const start = await proxy.fetch(request("connect", { upload: true }), env);
  assert.deepEqual(await start.json(), {
    userCode: "ABCD-1234",
    token: "sealed.request",
  });
  const pending = session(start);
  const [url, init] = get.mock.calls[0].arguments;
  assert.equal(url, "https://trackselecta.com/api/mcp/connect");
  const { keyHash, prefix, ...args } = JSON.parse(String(init.body));
  assert.match(keyHash, /^[a-f0-9]{64}$/);
  assert.match(prefix, /^sk_[a-zA-Z0-9_-]{8}$/);
  assert.deepEqual(args, {
    client: "desktop",
    name: "Selecta in this browser",
    scopes: ["vault:read", "vault:write"],
  });
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
  assert.equal((await send("list", pending)).status, 401);
  assert.equal((await send("status", pending, "0".repeat(32))).status, 401);
  assert.equal((await send("status", pending + "ff")).status, 401);
  assert.equal(get.mock.callCount(), 1);
  assert.equal((await send("status", pending)).status, 200);
  const active = await send("account", pending);
  const cookie = session(active);
  assert.deepEqual(await active.json(), { name: "Owner", write: false });
  assert.equal((await send("list", cookie)).status, 200);
  assert.equal((await send("private", cookie)).status, 403);
  for (const path of [
    "playlists",
    "playlist",
    "create",
    "edit",
    "trash",
    "preparation",
    "save-preparation",
  ]) {
    assert.equal((await send(path, cookie)).status, 403);
  }
  assert.equal((await send("status", cookie)).status, 401);
  const ended = await send("revoke", cookie);
  assert.match(ended.headers.get("set-cookie") || "", /Max-Age=0/);
  const read = await proxy.fetch(request("connect", { upload: false }), env);
  assert.equal(read.status, 200);
  assert.deepEqual(
    JSON.parse(String(get.mock.calls.at(-1)?.arguments[1]?.body)).scopes,
    ["vault:read"],
  );
});

test("The published browser bundle must match the pin and size budget", async () => {
  const data = Buffer.from("test bundle");
  const digest = createHash("sha256").update(data).digest("hex");
  const read = async (url: string, init: RequestInit) => {
    assert.equal(
      url,
      "https://trackselecta.com/vault-workers/" + digest + ".js",
    );
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    return new Response(data);
  };
  assert.deepEqual(await pinnedVaultWorker(digest, read), data);
  await assert.rejects(pinnedVaultWorker("invalid", read), /SHA-256/);
  await assert.rejects(
    pinnedVaultWorker(digest, async () => new Response("changed")),
    /digest/,
  );
  await assert.rejects(
    pinnedVaultWorker(
      digest,
      async () => new Response(new Uint8Array(4 * 1024 * 1024 + 1)),
    ),
    /large/,
  );
});
