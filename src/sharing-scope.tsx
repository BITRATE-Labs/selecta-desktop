import { useId, useMemo, useRef, useState } from "react";
import { Icon } from "./icons";
import { PlaylistChoices, type PlaylistOption } from "./playlist-choices";
import type { ShareRule, SharingState } from "./sharing";

type List = SharingState["lists"][number];

function sharingOption(
  { key, title, folder, entries }: List,
  custom: boolean,
): PlaylistOption {
  const place =
    key === "all"
      ? ""
      : folder?.length
        ? folder.join(" / ")
        : key.startsWith("mine-")
          ? "My playlists"
          : "";
  return {
    key,
    name: title,
    place,
    icon: key === "all" ? "library" : "playlist",
    entries,
    status: custom ? "Custom access" : undefined,
    list: {
      text: title.toLowerCase(),
      all: (title + " " + place).toLowerCase(),
    },
  };
}

export function SharingScope({
  lists,
  scope,
  rules,
  choose,
}: {
  lists: List[];
  scope: string;
  rules: ShareRule[];
  choose: (key: string) => void;
}) {
  const [open, show] = useState(false);
  const id = useId();
  const head = useRef<HTMLButtonElement>(null);
  const selected = lists.find((l) => l.key === scope);
  const current = sharingOption(
    selected ?? { key: "all", title: "All tracks" },
    false,
  );
  const options = useMemo(() => {
    if (!open) return [];
    const customized = new Set(rules.map((r) => r.scope));
    return [
      sharingOption({ key: "all", title: "All tracks" }, false),
      ...lists.map((l) => sharingOption(l, customized.has(l.key))),
    ];
  }, [open, lists, rules]);
  function close() {
    show(false);
    head.current?.focus({ preventScroll: true });
  }
  return (
    <div
      className="sharingScope"
      data-agent-secret
      onKeyDown={(e) => {
        if (open && e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <span id={id + "-label"}>Share from my library</span>
      <button
        ref={head}
        type="button"
        aria-labelledby={id + "-label " + id + "-name"}
        data-id="sharing-scope"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show(true);
          }
        }}
        onClick={() => show(!open)}
      >
        <Icon name={current.icon} size={18} />
        <span id={id + "-name"}>
          <b dir="auto" data-hint-clip>
            {current.name}
          </b>
          {current.place && <small data-hint-clip>{current.place}</small>}
        </span>
        {current.entries != null && (
          <small>
            {current.entries} {current.entries === 1 ? "track" : "tracks"}
          </small>
        )}
        <Icon name="down" size={15} />
      </button>
      {open && (
        <div id={id}>
          <PlaylistChoices
            all={options}
            scopeKey={scope}
            label="Playlists"
            placeholder="Find a playlist or folder"
            empty="No playlists found"
            choose={(key) => {
              choose(key);
              close();
            }}
          />
        </div>
      )}
    </div>
  );
}
