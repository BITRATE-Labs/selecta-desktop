import type { Target } from "../../src/friend-vault";

const max = 128 * 1024 * 1024,
  part = 4 * 1024 * 1024;
const invalid = () => Error("The shared track changed. Choose it again.");
export async function friendAudio(
  target: Target,
  request: (args: Target & { index: number }) => Promise<Response>,
  check: () => void,
) {
  const chunks: ArrayBuffer[] = [];
  let index = 0,
    received = 0,
    size = 0,
    format = "";
  do {
    check();
    const response = await request({ ...target, index });
    check();
    const headers = response.headers;
    const ext = headers.get("X-Selecta-Format") ?? "";
    const length = Number(headers.get("X-Selecta-Size"));
    const next = Number(headers.get("X-Selecta-Next") ?? "");
    if (
      !response.ok ||
      headers.get("Content-Type") !== "application/octet-stream" ||
      !headers.has("X-Selecta-Next") ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      (index !== 0 && (size !== length || format !== ext)) ||
      (next !== 0 && next !== index + 4)
    )
      throw invalid();
    if (!/^(wav|mp3|flac)$/.test(ext))
      throw Error("Choose a WAV, MP3 or FLAC track.");
    if (length > max) throw Error("Choose a shared track under 128 MB.");
    format = ext;
    size = length;
    const bytes = await response.arrayBuffer();
    check();
    if (
      !bytes.byteLength ||
      bytes.byteLength > part ||
      (next && chunks.length && bytes.byteLength !== chunks[0].byteLength)
    )
      throw invalid();
    received += bytes.byteLength;
    if (received > size || (next === 0) !== (received === size) || index > 4096)
      throw invalid();
    chunks.push(bytes);
    index = next;
  } while (index);
  return new File(chunks, "Friend." + format);
}
