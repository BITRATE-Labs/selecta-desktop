// The desktop UI (index.html) as before, plus the stage page that Selecta
// serves to an OBS Browser Source under /<token>/ (src-tauri/src/desk/stage.rs).
import { join } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  experimental: {
    // The stage page starts this one from below its token path as well.
    renderBuiltUrl: (file) =>
      file.includes("mark-worker") ? { relative: true } : undefined,
  },
  build: {
    rollupOptions: {
      input: {
        index: join(import.meta.dirname, "index.html"),
        stage: join(import.meta.dirname, "stage.html"),
      },
    },
  },
  plugins: [
    {
      // The stage page lives below a token path, so its asset links must be
      // relative. The main window keeps Vite's default absolute links.
      name: "selecta-stage-relative",
      transformIndexHtml: {
        order: "post",
        handler: (html, { path }) =>
          path.endsWith("stage.html")
            ? html.replaceAll('"/assets/', '"./assets/')
            : html,
      },
    },
  ],
});
