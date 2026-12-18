// The browser site. `npm run web:build` writes static files to web/dist.
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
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
  const csp = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    // Vite's dev server injects styles and a hot-reload socket.
    dev ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
    "img-src 'self'",
    `connect-src 'self' ${relaySrc}${loopback}${dev ? " ws://localhost:*" : ""}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    root: import.meta.dirname,
    envDir: import.meta.dirname,
    build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
    worker: { format: "es" },
    plugins: [
      {
        name: "selecta-csp",
        transformIndexHtml: (html) => html.replace("%SELECTA_CSP%", csp),
        // Cloudflare Pages and Workers static assets read this file. A
        // header can also forbid framing, which a meta policy cannot.
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "_headers",
            source: [
              "/*",
              `  Content-Security-Policy: ${csp}; frame-ancestors 'none'`,
              "  X-Content-Type-Options: nosniff",
              "  Referrer-Policy: no-referrer",
              "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
              "",
            ].join("\n"),
          });
        },
      },
    ],
  };
});
