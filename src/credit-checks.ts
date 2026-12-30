import type { Song } from "./api";
import { suggestMissing, type Enrichment } from "./enrichment-data.ts";
import { tagKey } from "./local-tags.ts";

type PromptSession = {
  prompt: (text: string, options: { signal: AbortSignal }) => Promise<string>;
  destroy: () => void;
};
type LocalModel = {
  availability: () => Promise<string>;
  create: (opts: { signal: AbortSignal }) => Promise<PromptSession>;
};
type CreditWork = {
  current: (key: string) => Enrichment | undefined;
  accept: (song: Song, key: string, row: Enrichment) => void;
  persist: () => Promise<void>;
  ready: () => boolean;
  wait: (busy: boolean) => Promise<void>;
};

// Only an installed model can run unattended. No download, account, or remote
// service is required. Keep just one prompt in flight and discard its context.
export async function checkCredits(
  songs: Song[],
  signal: AbortSignal,
  work: CreditWork,
  model = (globalThis as typeof globalThis & { LanguageModel?: LocalModel })
    .LanguageModel,
) {
  if (!model || signal.aborted || (await model.availability()) !== "available")
    return;
  let changed = 0;
  async function prompt(text: string) {
    do {
      signal.throwIfAborted();
      await work.wait(!work.ready());
      signal.throwIfAborted();
    } while (!work.ready());
    const session = await model!.create({ signal });
    try {
      signal.throwIfAborted();
      return await session.prompt(text, { signal });
    } finally {
      session.destroy();
    }
  }
  try {
    for (let i = 0; i < songs.length; i++) {
      if (i && i % 128 === 0) await work.wait(false);
      if (signal.aborted) return;
      const song = songs[i],
        key = tagKey(song);
      const proposal = await suggestMissing(song, work.current(key), prompt);
      if (signal.aborted || !proposal) continue;
      const energy = work.current(key)?.fields.energy;
      if (energy) proposal.fields.energy = energy;
      work.accept(song, key, proposal);
      if (++changed % 16 === 0) await work.persist();
    }
  } finally {
    if (changed % 16) await work.persist();
  }
}
