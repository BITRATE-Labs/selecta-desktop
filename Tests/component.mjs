// Render one React fixture in a disposable, muted browser. Each test supplies
// its own page, so animation counts and input focus stay local to that test.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";
import { build } from "esbuild";
import { browser, serve } from "../web/cdp.mjs";

// Vite turns these imports into an address. No test here loads one.
const workerUrls = {
  name: "worker-urls",
  setup(build) {
    build.onResolve({ filter: /\?worker&url$/ }, ({ path }) => ({
      path,
      namespace: "worker-url",
    }));
    build.onLoad({ filter: /./, namespace: "worker-url" }, () => ({
      contents: 'export default ""',
    }));
  },
};

export async function component({ html, contents, flags = [] }, check) {
  const root = resolve(tmpdir());
  const dir = await mkdtemp(join(root, "selecta-component-"));
  let server, edge;
  try {
    await writeFile(
      join(dir, "index.html"),
      '<meta charset="utf-8">' +
        html +
        '<script type="module" src="/test.js"></script>',
    );
    await build({
      bundle: true,
      jsx: "automatic",
      format: "esm",
      outfile: join(dir, "test.js"),
      // Component tests bundle without Vite or a configured service endpoint.
      define: {
        "process.env.NODE_ENV": '"production"',
        "import.meta.env": "{}",
        "import.meta.glob": "noFiles",
      },
      banner: { js: "const noFiles = () => ({});" },
      plugins: [workerUrls],
      loader: { ".vert": "text", ".frag": "text", ".glsl": "text" },
      stdin: { loader: "tsx", resolveDir: process.cwd(), contents },
    });
    server = await serve(dir);
    edge = await browser(join(dir, "profile"), dir, ["--mute-audio", ...flags]);
    const { call, evaluate: read } = edge.page;
    const navigate = () =>
      call("Page.navigate", {
        url: "http://127.0.0.1:" + server.address().port + "/index.html",
      });
    const until = async (test) => {
      for (let i = 0; i < 100; i++) {
        if (await read(test)) return;
        await pause(40);
      }
      throw Error(
        [
          "Timed out waiting for " + test,
          await read("document.body?.innerText"),
          ...edge.logs,
        ].join("\n"),
      );
    };
    await check({ call, read, navigate, until, logs: edge.logs });
  } finally {
    edge?.close();
    server?.close();
    if (dirname(dir) === root) {
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 100,
      });
    }
  }
}
