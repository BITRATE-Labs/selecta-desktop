import { prepareFile } from "vault-prepare";
import { downloadFromVault, uploadToVault } from "vault-transfer";

function storage(url, options) {
  if (new URL(url).origin !== "https://upbeat-cormorant-912.convex.cloud")
    throw Error("Unexpected storage location");
  return fetch(url, { ...options, credentials: "omit", redirect: "error" });
}
self.onmessage = async ({ data: { key, op, args } }) => {
  let message = "Vault transfer failed. Check your connection and try again.";
  async function post(action, body) {
    const response = await fetch("/api/vault/" + action, {
      method: "POST",
      headers: {
        authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      if ([401, 403].includes(response.status))
        message = "Check your Vault key and its permissions.";
      else if (response.status === 429)
        message = "Vault is busy. Try again shortly.";
      else message = "Vault refused the request (" + response.status + ").";
      throw Error();
    }
    return response.json();
  }
  try {
    if (op === "list")
      return self.postMessage({ result: await post("list", args) });
    if (op === "download") {
      const { plaintext, filename } = await downloadFromVault(args.entryId, {
        keyFor: () => post("download", args),
        fetchImpl: storage,
      });
      return self.postMessage({ result: new File([plaintext], filename) });
    }
    if (op !== "upload") throw Error();
    const bytes = new Uint8Array(await args.arrayBuffer());
    const prepared = await prepareFile(bytes, args.name, args.lastModified, {
      analyse: false,
    });
    if (prepared.status !== "ready") {
      message = "Cannot read this audio file.";
      throw Error();
    }
    const upload = (operation, data) => post("upload", { operation, ...data });
    const folderId = await upload("ensureFolder", { name: "DJ app" });
    const result = await uploadToVault(
      bytes,
      { track: prepared.track, folderId, filename: args.name },
      {
        startUpload: ({ track, folderId }) =>
          upload("start", { track, folderId }),
        putBytes: async (session, ciphertext) => {
          const r = await storage(session.uploadUrl, {
            method: "POST",
            body: ciphertext,
            headers: { "content-type": "application/octet-stream" },
          });
          if (!r.ok) throw Error();
          const { storageId } = await r.json();
          const attached = await upload("attach", {
            sessionId: session.sessionId,
            stored: storageId,
          });
          if (!attached.ok) throw Error();
        },
        commitUpload: (args) => upload("commit", args),
        releaseCiphertext: (sessionId) => upload("discard", { sessionId }),
      },
    );
    self.postMessage({ result: { entryId: result.entryId } });
  } catch {
    self.postMessage({ error: message });
  }
};
