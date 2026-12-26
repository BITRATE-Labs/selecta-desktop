// The release signing key comes from the SELECTA_UPDATE_SIGNING_KEY secret in
// CI, or from its DPAPI-protected copy under the publishing Windows account.
// Never print it, pass it on a command line or write it to a file.
import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { releaseChannel } from "./update-channel.mjs";

const store = () =>
  join(
    process.env.LOCALAPPDATA,
    "Selecta Desktop Publisher",
    "stable",
    "signing.dpapi",
  );
const signingContext = "selecta-desktop/publisher/v1/sign";

// Keep the plaintext off the command line, the environment and the filesystem.
function unprotect(bytes) {
  assert.equal(process.platform, "win32");
  const command = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security.Cryptography.ProtectedData",
    "$inputBytes=[IO.MemoryStream]::new()",
    "[Console]::OpenStandardInput().CopyTo($inputBytes)",
    "$entropy=[Convert]::FromBase64String('" +
      Buffer.from(signingContext).toString("base64") +
      "')",
    "$outBytes=[Security.Cryptography.ProtectedData]::Unprotect($inputBytes.ToArray(),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::OpenStandardOutput().Write($outBytes,0,$outBytes.Length)",
  ].join("; ");
  const result = spawnSync(
    "pwsh.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, input: bytes, timeout: 20000 },
  );
  if (result.status !== 0 || !result.stdout?.length)
    throw new Error(
      "Windows could not unlock the signing key for this account.",
    );
  return result.stdout;
}

export function signingKey() {
  const secret = process.env.SELECTA_UPDATE_SIGNING_KEY;
  if (secret) return createPrivateKey(secret);
  const bytes = unprotect(readFileSync(store()));
  try {
    return createPrivateKey({ key: bytes, format: "der", type: "pkcs8" });
  } finally {
    bytes.fill(0);
  }
}
export const publicHex = (key) =>
  Buffer.from(
    createPublicKey(key).export({ format: "jwk" }).x,
    "base64url",
  ).toString("hex");

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [action] = process.argv.slice(2);
  const { feed, key } = releaseChannel();
  const signing = signingKey();
  assert.equal(publicHex(signing), key, "Different signing identity");
  if (action === "export-to-github") {
    // Pipe the PEM to gh over stdin. It never reaches the terminal or a file.
    const repo = new URL(feed).pathname.split("/").slice(1, 3).join("/");
    const result = spawnSync(
      "gh",
      [
        "secret",
        "set",
        "SELECTA_UPDATE_SIGNING_KEY",
        "--env",
        "release",
        "--repo",
        repo,
      ],
      {
        input: signing.export({ format: "pem", type: "pkcs8" }),
        stdio: ["pipe", "inherit", "inherit"],
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, "gh secret set failed");
  } else assert.equal(action, "inspect", "Use inspect or export-to-github");
  console.log(JSON.stringify({ feed, key }));
}
