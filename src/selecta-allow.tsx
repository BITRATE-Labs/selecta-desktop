import { useEffect, useRef, useState } from "react";
import { send } from "./api";
import { pollAccount, type Status } from "./selecta-account";
import "./selecta.css";

const patience = 10 * 60_000;
/** Adds permissions to the sign-in in use. The click that counts is the one in
 * the member's browser. Closing this only stops waiting for it. */
export function AllowMore({
  text,
  scopes,
  done,
  warn,
}: {
  text: string;
  scopes: string[];
  done: (next: Status) => void;
  warn: (problem: string) => void;
}) {
  const [waiting, wait] = useState(false);
  const opening = useRef(false);
  // Also over when the sign-in itself has ended.
  function settled(next: Status) {
    const over =
      !next.configured || scopes.every((s) => next.scopes?.includes(s));
    if (over) done(next);
    return over;
  }
  useEffect(() => {
    if (!waiting) return;
    const stop = pollAccount(
      () =>
        send<Status>("selecta", { op: "account" }).catch(() =>
          send<Status>("selecta", { op: "session" }),
        ),
      settled,
    );
    const late = window.setTimeout(() => {
      wait(false);
      warn("This wasn’t allowed in time. Try again.");
    }, patience);
    return () => {
      stop();
      clearTimeout(late);
    };
    // The callbacks change on every render. Restarting for them would
    // postpone each question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  async function open() {
    if (opening.current) return;
    opening.current = true;
    warn("");
    try {
      await send("selecta", { op: "allow", scopes });
      wait(true);
    } catch (e) {
      // It may have been allowed after an earlier Cancel.
      const now = await send<Status>("selecta", { op: "account" }).catch(
        () => undefined,
      );
      if (!now || !settled(now)) warn(String(e));
    } finally {
      opening.current = false;
    }
  }
  return (
    <div className="allowMore" data-agent-secret>
      <p>{text}</p>
      <div>
        <span role="status">{waiting && "Waiting for your browser…"}</span>
        <button
          type="button"
          className={waiting ? "" : "primary"}
          data-id={waiting ? "selecta-allow-cancel" : "selecta-allow"}
          onClick={() => (waiting ? wait(false) : void open())}
        >
          {waiting ? "Cancel" : "Allow in browser"}
        </button>
      </div>
    </div>
  );
}

const areas = {
  library: "library",
  vault: "Vault",
  playlists: "playlists",
  friends: "friends",
};
/** What this sign-in lacks besides Ask, which has its own place on the desk. */
export function AllowRest({
  more = [],
  ...rest
}: {
  more?: string[];
  done: (next: Status) => void;
  warn: (problem: string) => void;
}) {
  const scopes = more.filter((scope) => scope !== "agent:chat");
  const names = Object.entries(areas).flatMap(([area, name]) =>
    scopes.some((scope) => scope.startsWith(area + ":")) ? name : [],
  );
  if (!names.length) return null;
  return (
    <AllowMore
      text={
        "This sign-in doesn’t have full access to your " +
        new Intl.ListFormat("en-GB").format(names) +
        "."
      }
      scopes={scopes}
      {...rest}
    />
  );
}
