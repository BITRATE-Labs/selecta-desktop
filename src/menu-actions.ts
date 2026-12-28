import type { Glyph } from "./icons";

export type MenuItem = {
  id?: string;
  name: string;
  run: (gesture?: Event) => void;
  icon?: Glyph;
  key?: string;
  unavailable?: boolean;
  selected?: boolean;
  hidden?: boolean;
  /** Start a group with a rule, or with a named heading. */
  separate?: boolean | string;
  /** Opt in navigation only. Never run a live, reset or toggle action from search. */
  find?: string;
};
export type MenuItems = Record<string, MenuItem[]>;

// The web build explains which menu entries are unavailable in the browser.
export const lacking = (item: MenuItem) =>
  (
    globalThis as { selectaUnavailable?: (item: string) => string | undefined }
  ).selectaUnavailable?.(item.id ?? item.name);

export function menuActions(items: MenuItems) {
  return Object.entries(items).flatMap(([menu, entries]) =>
    entries.flatMap((item) => {
      if (item.find == null || item.hidden || item.unavailable || lacking(item))
        return [];
      const label = item.name.replace(/…$/, "");
      return [
        {
          id: item.id ?? label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          label,
          words: item.find + " " + menu,
          menu,
          shortcut: item.key,
          run: item.run,
        },
      ];
    }),
  );
}
export type Action = ReturnType<typeof menuActions>[number];
