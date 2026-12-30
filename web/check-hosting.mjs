// Run the built site under the exact Worker runtime used for deployment.
// All outbound requests go to these fixtures, including the Vault check.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { roomLink } from "../src/room-link.ts";

const wrangler = createRequire(resolve(process.argv[2], "package.json"));
const { unstable_readConfig } = wrangler("wrangler");
const { Miniflare, convertV4MiniflareOptions, Response } =
  wrangler("miniflare");
const { buildSync } = wrangler("esbuild");
const config = unstable_readConfig({ config: "web/wrangler.jsonc" });
const assets = config.assets;
const directory = resolve(process.argv[3] ?? "web/dist");
const room = "39".repeat(32);
const origin = "https://selecta.basicbit.net";
const script = buildSync({
  entryPoints: [config.main],
  target: "es2022",
  format: "esm",
  bundle: true,
  write: false,
}).outputFiles[0].text;
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    modules: true,
    script,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    bindings: {
      SELECTA_VAULT_SESSION: "0".repeat(64),
      SELECTA_VAULT_SHA256: "1".repeat(64),
    },
    assets: {
      directory,
      binding: assets.binding,
      run_worker_first: assets.run_worker_first,
      routerConfig: { has_user_worker: true },
      assetConfig: { not_found_handling: assets.not_found_handling },
    },
    async outboundService(request) {
      if (request.url === "https://selecta-rooms.basicbit.net/v1/rooms")
        return Response.json({
          rooms: [{ room, name: "Test room", dj: "Test host" }],
        });
      if (request.url === "https://trackselecta.com/api/mcp/connect")
        return new Response(null, { status: 429 });
      throw Error("Unexpected outbound request");
    },
  }),
);
try {
  const get = (path) =>
    runtime.dispatchFetch(new URL(path, origin).href, { redirect: "manual" });
  for (const [route, file] of [
    ["/", "index.html"],
    ["/app", "app.html"],
    ["/download", "download.html"],
  ]) {
    const page = await get(route);
    assert.equal(page.status, 200);
    assert.match(
      page.headers.get("content-security-policy"),
      /frame-ancestors 'none'/,
    );
    const html = await page.text();
    assert.equal(html, readFileSync(resolve(directory, file), "utf8"));
    assert.ok(html.includes('rel="canonical" href="' + origin + route + '"'));
    assert.ok(
      html.includes(
        'property="og:image" content="' + origin + '/selecta-card.png?v=2"',
      ),
    );
    assert.equal(html.match(/name="description"/g)?.length, 1);
  }
  const image = await get("/selecta-card.png?v=2");
  assert.equal(image.headers.get("content-type"), "image/png");
  const png = Buffer.from(await image.arrayBuffer());
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.match((await get("/sitemap.xml")).headers.get("content-type"), /xml/);
  assert.equal((await get("/missing/page")).status, 404);
  assert.equal((await get("/practice")).status, 302);
  const url = roomLink(room);
  const redirect = await get(url.replace("https:", "http:"));
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), url);
  const preview = await get(url);
  assert.match(preview.headers.get("cache-control"), /no-store/);
  const text = await preview.text();
  assert.ok(text.includes('property="og:title" content="Test room"'));
  assert.ok(text.includes("Hosted by Test host."));
  assert.ok(!text.includes(room));

  // A rejected upstream device request must reach the service, not fail
  // locally because the Worker cannot construct the request.
  const connect = await runtime.dispatchFetch(origin + "/api/vault/connect", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      origin,
      "x-selecta-tab": "0".repeat(32),
    },
    body: JSON.stringify({ upload: false }),
  });
  assert.equal(connect.status, 429);
  console.log(
    "Checked site metadata, room previews, redirects and the Vault route.",
  );
} finally {
  await runtime.dispose();
}
