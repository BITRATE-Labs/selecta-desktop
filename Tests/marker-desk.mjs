// Run each synthetic desk against the built app in a fresh browser profile.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { browser, serve } from "../web/cdp.mjs";

export async function openMarkerDesk(prefix, output) {
  const temp = await mkdtemp(join(tmpdir(), prefix));
  const shots = resolve(output ?? temp);
  async function discard() {
    try {
      await rm(temp, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 150,
      });
    } catch {
      /* The browser can hold its profile briefly. */
    }
  }
  await mkdir(shots, { recursive: true });
  const server = await serve(resolve("dist"));
  try {
    const edge = await browser(join(temp, "profile"), shots);
    return { edge, server, discard };
  } catch (error) {
    server.close();
    await discard();
    throw error;
  }
}
