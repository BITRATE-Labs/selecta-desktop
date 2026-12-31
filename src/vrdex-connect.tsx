import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { send } from "./api";
import { Empty } from "./empty";
import { pollAccount, type Status } from "./selecta-account";
import { AllowMore } from "./selecta-allow";
import { vaultAccount } from "./vault-state";
import { vrdexAccount, watchVrdexAccount } from "./vrdex-account";

export const useVrdexAccount = () =>
  useSyncExternalStore(watchVrdexAccount, vrdexAccount);

/** The connected VRDex profile. One is used as it is, several are a choice. */
export function VrdexConnection() {
  const { link, allowed } = useVrdexAccount();
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const stop = useRef<() => void>(undefined);
  const connected = link?.state === "connected";
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => {
    if (!connected) return;
    // VRDex may be slow. The last answer stays until a new one is here.
    void send<Status>("selecta", { op: "vrdex_refresh" })
      .then(vaultAccount)
      .catch(() => {});
  }, [connected]);
  async function connect() {
    warn("");
    try {
      await send("selecta", { op: "profile" });
      stop.current?.();
      stop.current = pollAccount(
        () => send<Status>("selecta", { op: "account" }),
        (next) => {
          vaultAccount(next);
          return vrdexAccount().link?.state === "connected";
        },
      );
    } catch (e) {
      warn(String(e));
    }
  }
  async function choose(profileId: string) {
    warn("");
    wait(true);
    try {
      vaultAccount(
        await send<Status>("selecta", { op: "vrdex_choose", profileId }),
      );
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  if (!allowed)
    return (
      <AllowMore
        small
        name="No full access to your friends"
        scopes={["friends:read", "friends:write"]}
        done={vaultAccount}
        warn={warn}
      />
    );
  if (link === undefined) return null;
  return (
    <section className="vrdexConnection" data-id="vrdex-connection">
      {!connected ? (
        <button
          type="button"
          className="primary"
          data-id="vrdex-connect"
          onClick={() => void connect()}
        >
          {link ? "Reconnect VRDex" : "Connect VRDex"}
        </button>
      ) : link.people.length === 0 ? (
        <Empty small icon="people" name="No VRDex profile" />
      ) : (
        <fieldset disabled={busy} aria-label="VRDex profile">
          {link.people.map((p) => (
            <label className="check" key={p.id}>
              {link.people.length > 1 && (
                <input
                  type="radio"
                  name="vrdex-profile"
                  data-id={"vrdex-choose-" + p.slug}
                  checked={p.id === link.chosen}
                  disabled={!p.public}
                  onChange={() => void choose(p.id)}
                />
              )}
              <span>
                <strong>{p.name}</strong>
                <small>
                  {p.public ? "vrdex.net/" + p.slug : "Not public on VRDex"}
                </small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
