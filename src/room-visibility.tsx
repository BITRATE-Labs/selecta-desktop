import { useState } from "react";
import { Icon } from "./icons";
import { Pop } from "./pop";
import { setListing } from "./public-rooms";
import "./room-visibility.css";

export function RoomVisibility({
  listed,
  change,
  prefix = "start",
}: {
  listed: boolean;
  change: (value: boolean) => void;
  prefix?: "start" | "startup";
}) {
  return (
    <div className="roomVisibility">
      <span>Visibility</span>
      <div
        role="group"
        aria-label="Room visibility"
        className="roomChoice"
        data-public={listed}
      >
        <button
          type="button"
          className="bare"
          data-id={prefix + "-private"}
          aria-pressed={!listed}
          data-hint="Only people with an invite or listener code can join"
          onClick={() => {
            if (listed) change(false);
          }}
        >
          <Icon name="lock" size={14} />
          Private
        </button>
        <button
          type="button"
          className="bare"
          data-id={prefix + "-listed"}
          aria-pressed={listed}
          data-hint="Anyone can find this room and listen"
          onClick={() => {
            if (!listed) change(true);
          }}
        >
          <Icon name="people" size={15} />
          Public
        </button>
      </div>
    </div>
  );
}

// A live visibility change never switches the next room's default.
export function LiveVisibility({
  listed,
  name,
}: {
  listed: boolean;
  name: string;
}) {
  const [confirm, show] = useState(false);
  const [busy, wait] = useState(false);
  const action = listed ? "Make private" : "Make public";
  const close = () => show(false);
  async function apply() {
    if (busy) return;
    wait(true);
    try {
      if (await setListing(listed ? null : name)) close();
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="roomVisibility">
        <span className="visibilityCurrent" data-public={listed}>
          <Icon name={listed ? "people" : "lock"} size={15} />
          {listed ? "Public" : "Private"}
        </span>
        <button
          type="button"
          data-id="list-publicly"
          disabled={busy || (!listed && !name)}
          onClick={() => show(true)}
        >
          {action}
        </button>
      </div>
      {confirm && (
        <Pop
          title={listed ? "Make this room private?" : "Make this room public?"}
          close={close}
        >
          <p className="visibilityPrompt">
            {listed ? (
              "This room will disappear from Public rooms. Everyone here can stay."
            ) : (
              <>
                <strong>{name}</strong> will appear in Public rooms. Anyone can
                join as a listener.
              </>
            )}
          </p>
          <div className="roomButtons">
            <button type="button" data-id="cancel-visibility" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              data-id="confirm-visibility"
              onClick={() => void apply()}
            >
              {action}
            </button>
          </div>
        </Pop>
      )}
    </>
  );
}
