import { useEffect, useState, useRef, useSyncExternalStore } from "react";
import type { Keep } from "./selecta-vault";
import { send } from "./api";
import { startVault } from "./vault-state";
import { Icon } from "./icons";
import { browserMusic } from "./browser-music";

export type Status = {
  configured: boolean;
  lab: boolean;
  vault: boolean;
  scopes?: string[];
  /** Kept on this computer until someone signs out. */
  stays: boolean;
  pending: { code: string } | null;
  name?: string | null;
  member?: string | null;
  revoked?: boolean;
};
const poll = 2000;
export function SelectaSignIn({
  state,
  update,
  warn,
  intro,
}: {
  state: Status;
  intro?: string;
  update: (next: Status) => void;
  warn: (problem: string) => void;
}) {
  const [busy, work] = useState(false);
  const [copied, markCopied] = useState(false);
  const [manual, copyByHand] = useState(false);
  const [opened, markOpened] = useState(false);
  const output = useRef<HTMLOutputElement>(null);
  const code = state.pending?.code;
  useEffect(() => {
    if (!code) return;
    let timer: number;
    let mounted = true;
    let checking = false;
    const ask = () => {
      if (checking || !mounted) return;
      checking = true;
      clearTimeout(timer);
      send<Status>("selecta", { op: "poll" })
        .catch(async (e) => {
          if (mounted) warn(String(e));
          return send<Status>("selecta", { op: "session" });
        })
        .then((next) => {
          if (!mounted) return;
          if (next.pending) timer = window.setTimeout(ask, poll);
          else update(next);
        })
        .catch(() => {
          if (mounted) timer = window.setTimeout(ask, poll);
        })
        .finally(() => {
          checking = false;
        });
    };
    timer = window.setTimeout(ask, poll);
    window.addEventListener("selecta-account-return", ask);
    return () => {
      mounted = false;
      clearTimeout(timer);
      window.removeEventListener("selecta-account-return", ask);
    };
    // The parent's callbacks change on every render. Restarting for them
    // would postpone each question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);
  async function copyOrOpenCode(open: boolean, copy = true) {
    if (busy || !code) return;
    work(true);
    warn("");
    try {
      if (copy) {
        try {
          await navigator.clipboard.writeText(code);
          markCopied(true);
          copyByHand(false);
        } catch {
          markCopied(false);
          copyByHand(true);
          if (output.current)
            window.getSelection()?.selectAllChildren(output.current);
          return;
        }
      }
      // Closing the window while the clipboard prompt is up cancels the launch.
      if (open && output.current?.textContent === code) {
        await send("selecta", { op: "open_page" });
        markOpened(true);
      }
    } catch (e) {
      warn(String(e));
    } finally {
      work(false);
    }
  }
  async function act(op: "sign_in" | "cancel_sign_in") {
    work(true);
    warn("");
    try {
      update(await send<Status>("selecta", { op }));
      markCopied(false);
      markOpened(false);
      copyByHand(false);
    } catch (e) {
      warn(String(e));
    } finally {
      work(false);
    }
  }
  function approvalStatus() {
    return (
      <div className="selSignInStatus">
        <span role="status" aria-live="polite">
          {opened ? (
            <>
              <i />
              Waiting for approval…
            </>
          ) : copied ? (
            "Code copied"
          ) : (
            ""
          )}
        </span>
        <button
          className="bare"
          data-id="selecta-cancel"
          disabled={busy}
          onClick={() => void act("cancel_sign_in")}
        >
          Cancel
        </button>
      </div>
    );
  }

  if (code)
    return (
      <div className="selConnect" data-agent-secret>
        <p>Paste this code in your browser to approve this computer.</p>
        <div className="selCodeBox">
          <output
            className="selCode"
            data-id="selecta-code"
            aria-label="Sign-in code"
            ref={output}
          >
            {code}
          </output>
          <button
            className="bare"
            data-id="selecta-copy"
            aria-label="Copy code"
            data-hint={copied ? "Copied" : "Copy code"}
            disabled={busy}
            onClick={() => void copyOrOpenCode(false)}
          >
            <Icon name={copied ? "check" : "copy"} size={18} />
          </button>
        </div>
        {manual && (
          <p className="selManual" role="alert">
            Clipboard unavailable. Press Ctrl+C to copy the selected code, then
            open your browser.
          </p>
        )}
        <button
          className={opened ? "selContinue" : "selContinue primary"}
          data-id={manual ? "selecta-manual" : "selecta-page"}
          disabled={busy}
          onClick={() => void copyOrOpenCode(true, !manual)}
        >
          {manual
            ? "Open browser"
            : opened
              ? "Copy + reopen browser"
              : "Copy + open browser"}
          <Icon name="outbound" size={16} />
        </button>
        {approvalStatus()}
      </div>
    );
  return (
    <div className="selConnect" data-agent-secret>
      <p>
        {intro ??
          "Connect your playlists and Vault to this computer. You’ll get a code to enter in your browser."}
      </p>
      <button
        className="selContinue primary"
        data-id="selecta-connect"
        disabled={busy}
        onClick={() => void act("sign_in")}
      >
        {busy ? "Getting your code…" : "Sign in to Selecta"}
        <Icon name="arrow" size={15} />
      </button>
      {!state.stays && (
        <small>
          <Icon name="lock" size={14} />
          You’ll sign out when Selecta closes.
        </small>
      )}
    </div>
  );
}

type Selection = {
  playlistKey?: string;
  keep?: Keep;
  friends?: boolean;
  vault?: boolean;
  whole?: boolean;
};
let select: ((v: Selection) => void) | undefined;
let chosen: Selection | undefined;
const listeners = new Set<() => void>();
function publish() {
  for (const hear of listeners) hear();
}
function subscribe(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}
/** Mounted by the live Windows desk. A browser or replay has no upload action. */
export function useSelectaAccount(open: () => void, available: boolean) {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!available) return;
    const endVault = startVault();
    select = (request) => {
      chosen = request;
      latest.current();
      publish();
    };
    const idle = () => !document.querySelector("dialog[open]");
    const resume = () => {
      // A visible code already has its own poller. Do not displace an editor
      // or re-open an account that has already finished signing in.
      if (!idle()) return;
      void send<Status>("selecta", { op: "session" })
        .then((state) => {
          if (active && state.pending && idle()) latest.current();
        })
        .catch(() => {});
    };
    let active = true;
    window.addEventListener("selecta-account-return", resume);
    if (location.hash === "#account") {
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
      latest.current();
    }
    publish();
    return () => {
      active = false;
      endVault();
      window.removeEventListener("selecta-account-return", resume);
      select = undefined;
      chosen = undefined;
      publish();
    };
  }, [available]);
}
export function openFriends() {
  if (browserMusic.selectaService)
    return browserMusic.selectaService("selecta");
  select?.({ friends: true });
}
export function openVault({ whole = false }: { whole?: boolean } = {}) {
  if (browserMusic.selectaService)
    return browserMusic.selectaService("selecta");
  select?.({ vault: true, whole });
}
export function openCloudPlaylists(playlistKey?: string) {
  if (browserMusic.selectaService)
    return browserMusic.selectaService("selecta");
  select?.({ playlistKey });
}
export function useVaultPicker() {
  const launch = useSyncExternalStore(subscribe, () => select);
  return launch ? (keep: Keep) => launch({ keep }) : undefined;
}
export function useAccountSelection(navigate: (request: Selection) => void) {
  const request = useSyncExternalStore(subscribe, () => chosen);
  const [initial] = useState(chosen);
  // The footer and decks remain accessible while the library shows cloud
  // playlists. A second shortcut should switch tabs on this same visit.
  useEffect(() => {
    if (!request || chosen !== request) return;
    chosen = undefined;
    publish();
    if (request !== initial) navigate(request);
  }, [initial, request, navigate]);
  return initial;
}
