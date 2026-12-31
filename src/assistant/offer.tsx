import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { AllowMore } from "../selecta-allow";
import type { Status } from "../selecta-account";
import { SelectaMark } from "../selecta-mark";
import { vaultAccount } from "../vault-state";
import "./panel.css";

const chat = ["agent:chat"];
/** The Ask button for an invited member whose sign-in doesn't have it yet. */
export default function Offer({ allowed }: { allowed: () => void }) {
  const [open, show] = useState(false);
  const [problem, warn] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (open) panel.current?.focus({ preventScroll: true });
  }, [open]);
  function close() {
    show(false);
    warn("");
    button.current?.focus();
  }
  function done(next: Status) {
    allowed();
    vaultAccount(next);
  }
  return (
    <>
      <button
        type="button"
        ref={button}
        data-id="assistant"
        data-agent-secret=""
        aria-label="Assistant"
        aria-pressed={open}
        className="bare askToggle"
        onClick={open ? close : () => show(true)}
        data-hint="Assistant"
      >
        <SelectaMark />
        <span>Ask</span>
      </button>
      {open &&
        createPortal(
          <aside
            ref={panel}
            tabIndex={-1}
            data-agent-secret=""
            className="askPanel askOffer"
            aria-label="Selecta assistant"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
          >
            <div className="askHeader">
              <button
                type="button"
                className="bare askAction"
                aria-label="Hide assistant"
                data-hint="Hide assistant"
                onClick={close}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <AllowMore
              text="Ask can find music, build sets and run the decks with you. It sends your questions and deck details to OpenAI."
              scopes={chat}
              done={done}
              warn={warn}
            />
            {problem && <p role="alert">{problem}</p>}
          </aside>,
          document.body,
        )}
    </>
  );
}
