import { prepareFile } from "vault-prepare";
import { downloadFromVault, uploadToVault } from "vault-transfer";

async function storage(url, options, limit) {
  const target = new URL(url);
  if (
    target.origin !== "https://upbeat-cormorant-912.convex.cloud" ||
    !target.pathname.startsWith("/api/storage/") ||
    target.username ||
    target.password
  )
    throw Error("Unexpected storage location");
  const response = await fetch(url, {
    method: options?.method ?? "GET",
    body: options?.body,
    headers: options?.headers,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  });
  // The SDK buffers the object to verify it. Bound the actual response,
  // including chunked transfers that have no Content-Length header.
  if (!response.ok || !response.body) throw Error();
  let remaining = limit;
  return new Response(
    response.body.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          remaining -= chunk.byteLength;
          if (remaining < 0) throw Error();
          controller.enqueue(chunk);
        },
      }),
    ),
  );
}
self.onmessage = async ({ data: { tab, op, args } }) => {
  let message = "Vault transfer failed. Check your connection and try again.";
  let status = 0;
  async function post(action, body) {
    const response = await fetch("/api/vault/" + action, {
      method: "POST",
      headers: {
        "x-selecta-tab": tab,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      status = response.status;
      if (status === 401) message = "Sign in to Selecta again.";
      else if (status === 403)
        message = "This sign-in does not allow that action.";
      else if (status === 404) message = "That track is no longer available.";
      else if (status === 413) message = "That file is too large.";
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
      const { plaintext, filename, fileSha } = await downloadFromVault(
        args.entryId,
        {
          keyFor: async () => {
            const result = await post("download", { entryId: args.entryId });
            if (
              !result ||
              result.fileSha !== args.fileSha ||
              result.sizeBytes !== args.sizeBytes
            )
              throw Error();
            return result;
          },
          fetchImpl: (url) => storage(url, undefined, args.sizeBytes),
        },
      );
      if (fileSha !== args.fileSha || plaintext.length !== args.sizeBytes)
        throw Error();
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
    // The private door accepts audio facts only. Do not publish the
    // track in the shared library or send local paths, tags or cue data.
    const {
      audioSha,
      audioDomain,
      fileSha,
      format,
      durationMs,
      sampleRate,
      channels,
      bitDepth,
      bitrateKbps,
    } = prepared.track;
    const track = {
      audioSha,
      audioDomain,
      fileSha,
      format,
      durationMs,
      sampleRate,
      channels,
      bitDepth,
      bitrateKbps,
    };
    const upload = (operation, data) => post("private", { ...data, operation });
    const folderId = await upload("ensureFolder", { name: "Selecta private" });
    // Catch the common retry without uploading the audio a second time.
    // Stop after one page. The service deduplicates across the whole Vault.
    const page = await post("list", { folderId });
    const existing = page.entries.find(
      (e) => e.fileSha === fileSha && e.sizeBytes === bytes.length,
    );
    if (existing)
      return self.postMessage({
        result: {
          entryId: existing.entryId,
          fileSha,
          folderId,
          existing: true,
        },
      });
    const result = await uploadToVault(
      bytes,
      { track, folderId, filename: args.name },
      {
        startUpload: ({ track, folderId }) =>
          upload("start", { track, folderId }),
        putBytes: async (session, ciphertext) => {
          const r = await storage(
            session.uploadUrl,
            {
              method: "POST",
              body: ciphertext,
              headers: { "content-type": "application/octet-stream" },
            },
            4096,
          );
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
    self.postMessage({
      result: { entryId: result.entryId, fileSha, folderId },
    });
  } catch {
    self.postMessage({ error: message, status });
  }
};
