import assert from "node:assert/strict";
import test from "node:test";
import { roomLink, surfaces, type RoomSurface } from "../../src/room-link.ts";
import { pageMetadata } from "../metadata.ts";
import web from "../worker.mjs";

const site = "https://selecta.basicbit.net";
const room = "19".repeat(32);
const env = {
  ASSETS: {
    async fetch(request: Request) {
      assert.equal(request.url, site + "/");
      assert.equal(request.headers.has("cookie"), false);
      assert.equal(request.headers.has("if-none-match"), false);
      return new Response(
        "<head>" + pageMetadata("/index.html") + "</head><main></main>",
        {
          headers: {
            "Content-Type": "text/html;charset=UTF-8",
            "Content-Security-Policy": "default-src 'none'",
            ETag: "stale",
            "Content-Length": "23",
            "Last-Modified": new Date().toUTCString(),
          },
        },
      );
    },
  },
};

test("every public short link has a server-rendered card using only the listed name and host", async (t) => {
  const lookup = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      rooms: [
        {
          room,
          name: 'A "set" & </title><script>$&',
          dj: "Host\n\u202e <live>",
          key: "private-key",
          listeners: 91728,
        },
      ],
    }),
  );
  const descriptions = new Set();
  for (const view of Object.keys(surfaces) as RoomSurface[]) {
    const url = roomLink(room, site, view);
    const response = await web.fetch(
      new Request(url + "?extra=private#skip", {
        headers: {
          "User-Agent": "Discordbot/2.0",
          Cookie: "session",
          "If-None-Match": "stale",
        },
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("content-security-policy"),
      "default-src 'none'",
    );
    for (const stale of ["etag", "content-length", "last-modified"])
      assert.equal(response.headers.has(stale), false);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    assert.match(response.headers.get("x-robots-tag")!, /noindex/);
    const html = await response.text();
    assert.equal(html.match(/<title>/g)?.length, 1);
    assert.equal(html.match(/property="og:title"/g)?.length, 1);
    assert.ok(html.includes('property="og:url" content="' + url + '"'));
    assert.ok(
      html.includes(
        'property="og:title" content="A &quot;set&quot; &amp; &lt;/title&gt;&lt;script&gt;$&amp;"',
      ),
    );
    assert.ok(html.includes("Hosted by Host &lt;live&gt;."));
    const image = site + "/selecta-card.png?v=2";
    assert.ok(html.includes('property="og:image" content="' + image + '"'));
    assert.ok(html.includes('name="twitter:image" content="' + image + '"'));
    assert.ok(html.includes("RGB and three-band color"));
    assert.ok(html.includes("summary_large_image"));
    assert.ok(!html.includes(room));
    assert.doesNotMatch(
      html,
      /91728|extra=|private|skip|<script>|canonical|\u202e/,
    );
    descriptions.add(html.match(/name="description" content="([^"]+)"/)?.[1]);
  }
  assert.equal(descriptions.size, 4);
  assert.equal(lookup.mock.callCount(), 4);
  for (const {
    arguments: [url, options],
  } of lookup.mock.calls) {
    assert.equal(url, "https://selecta-rooms.basicbit.net/v1/rooms");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test("missing, unlisted, ambiguous and offline rooms never name a host", async (t) => {
  const entry = { room, name: "Listing", dj: "Host" };
  const lookup = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("offline");
  });
  for (const data of [
    [],
    [entry, entry],
    [{ ...entry, room: "b".repeat(64) }],
    null,
    undefined,
  ]) {
    if (data !== undefined)
      lookup.mock.mockImplementationOnce(async () =>
        Response.json({ rooms: data }),
      );
    const html = await (
      await web.fetch(new Request(roomLink(room)), env)
    ).text();
    assert.match(html, /<title>Selecta · DJ room<\/title>/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(html, /Listing|Host|undefined|offline|canonical/);
  }
});

test("browser navigations and HEAD probes need no preview request", async (t) => {
  const noLookups = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected preview lookup");
  });
  const url = roomLink(room);
  const response = await web.fetch(
    new Request(url, { headers: { "Sec-Fetch-Mode": "navigate" } }),
    env,
  );
  assert.match(await response.text(), /<main><\/main>/);
  const head = await web.fetch(new Request(url, { method: "HEAD" }), env);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(noLookups.mock.callCount(), 0);
});

test("HTTP upgrades preserve the path and query, and never forward writes", async () => {
  const url = roomLink(room, site, "listen") + "?test=1";
  const insecure = url.replace("https:", "http:");
  const redirect = await web.fetch(new Request(insecure), {});
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), url);
  assert.equal(
    (await web.fetch(new Request(insecure, { method: "POST" }), {})).status,
    403,
  );
});
