// The public dispatch consumes one reviewed browser bundle. The SDK source
// and its build credentials never need to be available to the public runner.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

export async function pinnedVaultWorker(sha, get = fetch) {
  if (typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha))
    throw Error("Expected a lowercase Vault worker SHA-256.");
  const response = await get(
    "https://trackselecta.com/vault-workers/" + sha + ".js",
    {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!response.ok || !response.body) throw Error("Vault worker unavailable.");
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 4 * 1024 * 1024) throw Error("Vault worker is too large.");
    chunks.push(chunk);
  }
  const source = Buffer.concat(chunks);
  if (createHash("sha256").update(source).digest("hex") !== sha)
    throw Error("Unexpected Vault worker digest.");
  return source;
}

if (import.meta.main) {
  const source = await pinnedVaultWorker(process.env.SELECTA_VAULT_SHA256);
  await writeFile(process.argv[2], source);
}
