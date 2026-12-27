import { useSyncExternalStore } from "react";
import { complain } from "./api";
import { rules } from "./settings-registry";
import {
  canReset,
  chosen,
  resetSettings,
  subscribeSettings,
} from "./settings-store";
import labels from "./settings-labels.json";

export function reset(keys: string[]) {
  void resetSettings(keys).catch(complain);
}

export function Reset({
  name,
  disabled,
  describe,
}: {
  name: string;
  disabled?: boolean;
  describe?: boolean;
}) {
  const read = () => canReset(name) && chosen(name);
  const visible = useSyncExternalStore(subscribeSettings, read, read);
  if (!visible) return null;
  const full = labels.reset + " " + rules[name.split("@")[0]].label;
  return (
    <button
      type="button"
      className="bare resetSetting"
      data-id={"reset-" + name}
      aria-label={full}
      data-hint={full}
      disabled={disabled}
      onClick={() => reset([name])}
    >
      {describe ? full : labels.reset}
    </button>
  );
}
