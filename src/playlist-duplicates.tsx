import { setSetting, getSetting, useSetting } from "./settings-store";
import { createRoot } from "react-dom/client";
import { Pop } from "./widgets";
import { uniqueAdds } from "./library-drop";
import type { Playlist } from "./music";

type Choice = "add" | "skip";
const remember = (choice: string) => setSetting("library.duplicates", choice);
export function DuplicateSetting() {
  return (
    <label>
      Duplicate tracks
      <select
        value={useSetting("library.duplicates")}
        onChange={(e) => remember(e.currentTarget.value)}
      >
        <option value="ask">Ask each time</option>
        <option value="skip">Always skip</option>
        <option value="add">Always add</option>
      </select>
    </label>
  );
}

export async function confirmAdditions(
  list: Playlist,
  ids: string[],
  original?: string,
) {
  const fresh = uniqueAdds(list.ids, ids, original);
  const repeats = ids.length - fresh.length;
  if (!repeats) return ids;
  const saved = getSetting("library.duplicates");
  if (saved !== "ask") return saved === "add" ? ids : fresh;
  return new Promise<string[]>((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let save = false;
    function finish(choice?: Choice) {
      if (choice && save) remember(choice);
      root.unmount();
      host.remove();
      resolve(choice === "add" ? ids : choice === "skip" ? fresh : []);
    }
    root.render(
      <Pop
        title={repeats === 1 ? "Add another copy?" : "Add duplicate tracks?"}
        close={() => finish()}
      >
        <form className="duplicateTracks" onSubmit={(e) => e.preventDefault()}>
          <p>
            {ids.length === 1
              ? "This track is already in “" + list.name + "”."
              : repeats +
                (repeats === 1 ? " duplicate" : " duplicates") +
                " in “" +
                list.name +
                "”"}
          </p>
          <label className="check">
            <input
              type="checkbox"
              onChange={(e) => {
                save = e.currentTarget.checked;
              }}
            />
            Remember this option
          </label>
          <div className="line">
            <button
              type="button"
              // The dialog opens after React mounts. Let showModal pick Skip.
              ref={(node) => {
                if (node) node.autofocus = true;
              }}
              data-id="skip-duplicates"
              onClick={() => finish("skip")}
            >
              {ids.length === 1 ? "Skip" : "Skip duplicates"}
            </button>
            <button
              type="button"
              data-id="add-duplicates"
              onClick={() => finish("add")}
            >
              {ids.length === 1 ? "Add anyway" : "Add all"}
            </button>
          </div>
        </form>
      </Pop>,
    );
  });
}
