import assert from "node:assert/strict";
import test from "node:test";
import web from "../worker.mjs";

const person = {
  id: "p1",
  slug: "test-dj",
  profileType: "person",
  avatarImageUrl: "/api/v0/profiles/test-dj/assets/face/file",
  mediaKit: {
    primaryLogo: { imageUrl: "/api/v0/profiles/test-dj/assets/logo/file" },
  },
};
const env = { ASSETS: { fetch: () => assert.fail("Not a page") } };
const get = (path: string) =>
  web.fetch(new Request("https://selecta.basicbit.net/dj/" + path), env);

test("a DJ picture comes from VRDex itself and from nowhere else", async (t) => {
  const asked: string[] = [];
  let profile: unknown = person;
  let type = "image/webp";
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    asked.push(url.href);
    return url.pathname.endsWith("/file")
      ? new Response("picture", { headers: { "content-type": type } })
      : Response.json(profile);
  });
  const good = await get("test-dj/p1");
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("content-type"), "image/webp");
  assert.match(good.headers.get("content-security-policy")!, /sandbox/);
  assert.equal(await good.text(), "picture");
  assert.deepEqual(asked, [
    "https://vrdex.net/api/v0/people/test-dj",
    "https://vrdex.net/api/v0/profiles/test-dj/assets/logo/file",
  ]);
  type = "text/html";
  assert.equal((await get("test-dj/p1")).status, 404);
  type = "image/png";
  for (const other of [
    { ...person, id: "p2" },
    { ...person, profileType: "community" },
    { ...person, avatarImageUrl: undefined, mediaKit: undefined },
    {
      ...person,
      mediaKit: { primaryLogo: { imageUrl: "https://example.invalid/x.png" } },
    },
    {
      ...person,
      mediaKit: { primaryLogo: { imageUrl: "//example.invalid/x.png" } },
    },
  ]) {
    profile = other;
    assert.equal((await get("test-dj/p1")).status, 404);
  }
  assert.ok(asked.every((url) => url.startsWith("https://vrdex.net/")));
  const before = asked.length;
  for (const path of ["", "x/p1", "test-dj", "Test/p1", "test-dj/p1/more"])
    assert.equal((await get(path)).status, 404);
  assert.equal(asked.length, before);
});
