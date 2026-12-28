// The browser worklet sends one complete Shelf per edit. Keep merging and
// serializing large libraries off both the audio and interface threads.
import { openLibrary } from "./profile-library.ts";

let save: Awaited<ReturnType<typeof openLibrary>>["save"];

async function run(request: string | Uint8Array) {
  if (typeof request === "string") {
    // Let the startup snapshot go once the first edit replaces the base.
    const library = await openLibrary(request);
    save = library.save;
    return library.initial;
  }
  await save(request);
}

self.onmessage = ({ data }) => {
  const { id, request } = data;
  void run(request).then(
    (initial) => self.postMessage({ id, initial }),
    (error) => self.postMessage({ id, error: String(error) }),
  );
};
