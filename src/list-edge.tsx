import { Icon } from "./icons";

export function ListEdge({
  id,
  list,
  end,
  disabled,
  jump,
}: {
  id: string;
  list: "playlists" | "tracks";
  end: boolean;
  disabled: boolean;
  jump: () => void;
}) {
  const position = end ? "bottom" : "top";
  const label = "Scroll to " + position + " of " + list;
  return (
    <button
      type="button"
      aria-label={label}
      aria-controls={id}
      disabled={disabled}
      data-id={id + "-" + position}
      className={"sourceEdge " + position}
      data-hint={label}
      onClick={jump}
    >
      <Icon name="toTop" size={14} />
    </button>
  );
}
