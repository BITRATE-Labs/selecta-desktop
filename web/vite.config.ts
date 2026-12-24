// The browser site. `npm run web:build` writes static files to web/dist.
import { buildSync } from "esbuild";
import { join } from "node:path";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  const sdk = process.env.SELECTA_SDK_ROOT;
  const relay = env.VITE_SELECTA_RELAY || "selecta-rooms.basicbit.net";
  // A local `wrangler dev` relay (web/check-relay.mjs) has no TLS.
  const secure = !/^(127\.0\.0\.1|localhost):\d+$/.test(relay);
  const relaySrc = secure
    ? `https://${relay} wss://${relay}`
    : `http://${relay} ws://${relay}`;
  // Local checks dial a desktop clock on this computer without the relay.
  const dev = command === "serve";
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
    "img-src 'self' data:",
    `connect-src 'self' https://friends.selecta.basicbit.net ${analytics}${sdk ? "https://upbeat-cormorant-912.convex.cloud " : ""}${relaySrc}${loopback}${dev ? " ws://localhost:*" : ""}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    define: { "import.meta.env.VAULT_ENABLED": JSON.stringify(!!sdk && !dev) },
    root: import.meta.dirname,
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
        },
      },
    },
    worker: { format: "es" },
    plugins: [
      {
        name: "selecta-csp",
        // The desktop package version can be ahead of the published installer.
        transformIndexHtml: (html) =>
          html
            .replace("%SELECTA_CSP%", csp)
            .replaceAll("%WINDOWS_RELEASE%", "0.7.11"),
        // Cloudflare Pages and Workers static assets read this file. A
        // header can also forbid framing, which a meta policy cannot.
        generateBundle() {
          if (sdk) {
            const built = buildSync({
              entryPoints: [join(import.meta.dirname, "vault-transfer.mjs")],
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
            this.emitFile({
              type: "asset",
              fileName: "vault-transfer.js",
              source: built.outputFiles[0].contents,
            });
          }
          this.emitFile({
            type: "asset",
            fileName: "_headers",
            source: [
              "/",
              "  Cache-Control: no-store",
              "/app",
              "  Cache-Control: no-store",
              "/download",
              "  Cache-Control: no-store",
              "/listener.wasm",
              "  Cache-Control: no-cache",
              "/*",
              `  Content-Security-Policy: ${csp}; frame-ancestors 'none'`,
              "  X-Content-Type-Options: nosniff",
              "  Referrer-Policy: no-referrer",
              "  Permissions-Policy: camera=(), microphone=(self), geolocation=()",
              "",
            ].join("\n"),
          });
        },
      },
    ],
  };
});
