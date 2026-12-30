// Only the compact projection of a matched file goes to the audio thread.
// The picked database itself is never retained. Refresh is an explicit pick.
import type { Library } from "../../src/library-data.ts";
import { profileDatabase } from "../../src/window-storage.ts";
import { savedTransaction } from "./profile-db.ts";
import {
  selected,
  project,
  type Snapshot,
  type Pick,
  type LocalFile,
} from "./virtualdj-data.ts";

type Ask = <T>(req: Record<string, unknown>) => Promise<T>;
type Open = (picks: Pick[]) => Promise<Snapshot>;

function choose(folder: boolean) {
  const input = document.createElement("input");
  input.type = "file";
  input.hidden = true;
  input.dataset.id = "virtualdj-picker";
  if (folder) input.webkitdirectory = true;
  else {
    input.multiple = true;
    input.accept = ".xml,.vdjfolder,.m3u,.m3u8";
  }
  document.body.append(input);
  return new Promise<File[]>((resolve) => {
    input.oncancel = () => resolve([]);
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.click();
  }).finally(() => input.remove());
}

export function virtualDJ(ask: Ask, open: Open) {
  let stored: Snapshot | undefined;
  let active: ReturnType<typeof project> | undefined;
  let updates = Promise.resolve();
  function change(get: () => Promise<Snapshot | undefined>, save: boolean) {
    const key = profileDatabase("virtualdj");
    const update = updates.then(async () => {
      const next = await get();
      if (!next && !stored && !save) return;
      const view = next
        ? project(
            next,
            await ask<LocalFile[]>({ cmd: "virtualdj", action: "files" }),
          )
        : undefined;
      const rows = view?.rows ?? [];
      for (let i = 0; i === 0 || i < rows.length; i += 128) {
        await ask({
          cmd: "virtualdj",
          action: "stage",
          first: i === 0,
          rows: rows.slice(i, i + 128),
        });
      }
      if (save)
        await savedTransaction([key], "readwrite", (area) => {
          if (next) area.put(next, key);
          else area.delete(key);
        });
      try {
        await ask({ cmd: "virtualdj", action: "apply" });
      } catch (error) {
        // Keep the last working snapshot when files change during a pick.
        if (save)
          await savedTransaction([key], "readwrite", (area) => {
            if (stored) area.put(stored, key);
            else area.delete(key);
          });
        throw error;
      }
      stored = next;
      active = view;
    });
    updates = update.catch(() => {});
    return update;
  }
  return {
    restore: () =>
      change(
        () =>
          savedTransaction(
            [profileDatabase("virtualdj")],
            "readonly",
            (_, [value]) => value as Snapshot | undefined,
          ),
        false,
      ),
    async request(req: Record<string, unknown>) {
      if (req.provider !== "virtualdj")
        throw Error("This music library needs Selecta for Windows.");
      if (
        req.method === "reopen" ||
        req.method === "check" ||
        req.method === "detected"
      )
        return null;
      if (req.method === "disconnect")
        await change(async () => undefined, true);
      else if (["file", "folder", "refresh"].includes(String(req.method))) {
        const files = await choose(
          req.method === "folder" || req.method === "refresh",
        );
        if (!files.length) return null;
        const picks = selected(files);
        await change(() => open(picks), true);
      } else throw Error("Choose the VirtualDJ folder or database.xml.");
      return active?.summary ?? null;
    },
    async rematch() {
      if (stored) await change(async () => stored, false);
    },
    include(library: Library) {
      if (!active || !library.catalog) return;
      library.collections = {
        ...library.collections,
        virtualdj: active.summary,
      };
      library.catalog.collections = {
        ...library.catalog.collections,
        virtualdj: active.source,
      };
    },
  };
}
