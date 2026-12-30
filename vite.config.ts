// The desktop UI (index.html) as before, plus the stage page that Selecta
// serves to an OBS Browser Source under /<token>/ (src-tauri/src/desk/stage.rs).
import { join } from "node:path";
import { defineConfig } from "vite";
import { controlColors } from "./Scripts/control-colors.mjs";
import { notePages } from "./Scripts/note-pages.mjs";

export default defineConfig({
  css: { postcss: { plugins: [controlColors] } },
  experimental: {
    // Stage loads its workers beside the script under the same token path.
    renderBuiltUrl: (file) =>
      /(?:mark|stage-camera|stage-spout)-worker/.test(file)
        ? { relative: true }
        : undefined,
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
    notePages,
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
