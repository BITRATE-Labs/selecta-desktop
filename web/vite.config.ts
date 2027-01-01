// The browser site. `npm run web:build` writes static files to web/dist.
import { buildSync } from "esbuild";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import { whipOrigin } from "./src/whip-origin";
import { notePages } from "../Scripts/note-pages.mjs";
import { webStamp } from "../Scripts/notes.mjs";
import { controlColors } from "../Scripts/control-colors.mjs";
import { pageMetadata } from "./metadata.ts";

function vaultBuild(command: string) {
  const sdk = process.env.SELECTA_SDK_ROOT;
  const worker = process.env.SELECTA_VAULT_WORKER;
  if (command !== "serve" && !worker && process.env.SELECTA_VAULT_SHA256)
    throw Error("Missing the pinned browser Vault worker.");
  const vault = !!(sdk || worker) && command !== "serve";
  return { sdk, worker, vault };
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  const { sdk, worker, vault } = vaultBuild(command);
  const whip = whipOrigin(env.VITE_SELECTA_WHIP_URL);
  const relay = env.VITE_SELECTA_RELAY || "selecta-rooms.basicbit.net";
  // A local `wrangler dev` relay (web/check-relay.mjs) has no TLS.
  const secure = !/^(127\.0\.0\.1|localhost):\d+$/.test(relay);
  const relaySrc = secure
    ? `https://${relay} wss://${relay}`
    : `http://${relay} ws://${relay}`;
  // Local checks dial a desktop clock on this computer without the relay.
  const dev = command === "serve";
  const notes = dev ? "" : webStamp();
  const loopback =
    env.VITE_SELECTA_LOOPBACK === "1" || dev ? " ws://127.0.0.1:*" : "";
  const region = env.VITE_SELECTA_POSTHOG_REGION;
  const analytics =
    (region === "us" || region === "eu") &&
    /^phc_[A-Za-z0-9_-]{12,146}$/.test(env.VITE_SELECTA_POSTHOG_TOKEN ?? "")
      ? "https://" + region + ".i.posthog.com "
      : "";
  const csp = [
    "default-src 'none'",
    "media-src blob:",
    "script-src 'self' 'wasm-unsafe-eval'",
    // Vite's dev server injects styles and a hot-reload socket.
    dev ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
    // The desktop UI inlines its small SVG and PNG assets.
    "img-src 'self' data: blob:",
    `connect-src 'self' ws://127.0.0.1:39783 ${whip}https://friends.selecta.basicbit.net ${analytics}${vault ? "https://upbeat-cormorant-912.convex.cloud " : ""}${relaySrc}${loopback}${dev ? " ws://localhost:*" : ""}`,
    // A link for the installed app opens in a hidden frame.
    "frame-src selecta:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    define: { "import.meta.env.VAULT_ENABLED": JSON.stringify(vault) },
    root: import.meta.dirname,
    css: { postcss: { plugins: [controlColors] } },
    envDir: import.meta.dirname,
    // Practice runs the desktop UI (../src); its one Tauri import is
    // answered by the browser desk.
    resolve: {
      alias: {
        "@tauri-apps/api/core": join(import.meta.dirname, "src/tauri.ts"),
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: {
        input: {
          listen: join(import.meta.dirname, "index.html"),
          app: join(import.meta.dirname, "app.html"),
          download: join(import.meta.dirname, "download.html"),
          missing: join(import.meta.dirname, "404.html"),
        },
      },
    },
    worker: { format: "es" },
    plugins: [
      notePages,
      {
        name: "selecta-csp",
        // The desktop package version can be ahead of the published installer.
        transformIndexHtml: (html, ctx) =>
          html
            .replace("<!--page-metadata-->", pageMetadata(ctx.path))
            .replace(
              "</head>",
              (ctx.path === "/app.html" ? notes : "") + "</head>",
            )
            .replace("%SELECTA_CSP%", csp)
            .replaceAll("%WINDOWS_RELEASE%", "0.8.9"),
        // Cloudflare Pages and Workers static assets read this file. A
        // header can also forbid framing, which a meta policy cannot.
        generateBundle() {
          if (vault) {
            const entry = join(import.meta.dirname, "vault-transfer.mjs");
            // A prebuilt worker must use the same adapter and permissions
            // as this browser release.
            const digest = (data: string | Uint8Array) =>
              createHash("sha256").update(data).digest("hex");
            const header =
              "// Selecta Vault " +
              digest(readFileSync(entry, "utf8").replaceAll("\r\n", "\n")) +
              "\n";
            let source: string;
            if (worker) {
              const bytes = readFileSync(worker);
              if (
                sdk ||
                bytes.length > 4 * 1024 * 1024 ||
                digest(bytes) !== process.env.SELECTA_VAULT_SHA256
              )
                throw Error(
                  "Use one verified Vault worker or the website SDK.",
                );
              source = bytes.toString("utf8");
              if (
                !source.startsWith(header) ||
                digest(source) !== digest(bytes)
              )
                throw Error("Rebuild the Vault worker for this version.");
            } else if (sdk) {
              const built = buildSync({
                entryPoints: [entry],
                alias: {
                  "vault-prepare": join(
                    sdk,
                    "packages/sdk/src/import/prepare.ts",
                  ),
                  "vault-transfer": join(
                    sdk,
                    "packages/sdk/src/vault/transfer.ts",
                  ),
                },
                bundle: true,
                write: false,
                format: "esm",
                target: "es2022",
                minify: true,
              });
              source = header + built.outputFiles[0].text;
            } else throw Error("Missing Vault worker.");
            this.emitFile({
              type: "asset",
              fileName: "vault-transfer.js",
              source,
            });
          }
          this.emitFile({
            type: "asset",
            fileName: "_headers",
            source: [
              // Do not let the edge inject a script into HTML. A single
              // segment covers room codes, /app and /download. Keep large
              // binaries compressible and revalidate the WASM at launch.
              ...["/", "/:room", "/:room/", "/d/*", "/l/*", "/j/*"].flatMap(
                (path) => [path, "  Cache-Control: no-store, no-transform"],
              ),
              "/vault-transfer.js",
              "  ! Cache-Control",
              "  Cache-Control: no-store",
              "/listener.wasm",
              "  ! Cache-Control",
              "  Cache-Control: no-cache",
              ...[
                "/apple-touch-icon.png",
                "/selecta-card.png",
                "/selecta.svg",
              ].flatMap((path) => [
                path,
                "  ! Cache-Control",
                "  Cache-Control: public, max-age=86400",
              ]),
              "/*",
              "  Strict-Transport-Security: max-age=86400",
              `  Content-Security-Policy: ${csp}; frame-ancestors 'none'`,
              "  X-Content-Type-Options: nosniff",
              "  Referrer-Policy: no-referrer",
              "  Permissions-Policy: camera=(self), display-capture=(self), microphone=(self), geolocation=()",
              "/download*",
              "  ! Permissions-Policy",
              "  Permissions-Policy: camera=(), display-capture=(), microphone=(), geolocation=()",
              "",
            ].join("\n"),
          });
        },
      },
    ],
  };
});
