import { useState } from "react";
import { Pop } from "./widgets";

/** Ask before signing out. It ends the sync on this computer. */
export function SignOut({
  id,
  name,
  disabled,
  signOut,
}: {
  id: string;
  name?: string;
  disabled?: boolean;
  signOut: () => void;
}) {
  const [asking, ask] = useState(false);
  return (
    <>
      <button
        type="button"
        className="bare"
        data-id={id}
        disabled={disabled}
        onClick={() => ask(true)}
      >
        Sign out
      </button>
      {asking && (
        <Pop title="Sign out?" close={() => ask(false)}>
          {name && <p>{name}</p>}
          <div className="line">
            <button type="button" autoFocus onClick={() => ask(false)}>
              Cancel
            </button>
            <span className="grow" />
            <button
              type="button"
              className="bad"
              data-id={"confirm-" + id}
              onClick={() => {
                ask(false);
                signOut();
              }}
            >
              Sign out
            </button>
          </div>
        </Pop>
      )}
    </>
  );
}
