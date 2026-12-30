import { useCallback, useRef, useState } from "react";
import type { Snapshot } from "./api";
import { Icon } from "./icons";
import { openVault } from "./selecta-account";
import { BackgroundActivity } from "./stem-activity";
import { useStemWork } from "./stem-work";
import { useLibraryWork } from "./library-work";
import { usePreloadWork } from "./preload-work";
import { useVaultWork, VaultActivity } from "./vault-activity";
import "./background-work.css";

type Job = ReturnType<typeof useStemWork> & {
  id: string;
  label: string;
  resume?: () => Promise<void>;
};

export function BackgroundWork({ s }: { s: Snapshot }) {
  const [openDetails, showDetails] = useState(false);
  const vault = useVaultWork(openDetails);
  const stems = useStemWork(s);
  const library = useLibraryWork(s);
  const preload = usePreloadWork(s);
  const jobs: Job[] = [
    { id: "vault", label: "Vault sync", ...vault },
    { id: "library", label: "Track analysis and scans", ...library },
    { id: "stems", label: "Studio stems", ...stems },
  ];
  if (preload.canPause)
    jobs.push({ id: "preload", label: "Local track preloading", ...preload });
  const panel = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const dismissing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Keep a manual pause intact when releasing the group. A job resumed
  // separately can be paused again without becoming part of that group.
  const [held, setHeld] = useState<string[]>([]);
  const resume = jobs.filter(
    (job) => held.includes(job.id) && job.paused && job.canPause,
  );
  const available = jobs.filter((job) => job.canPause && !job.paused);
  const toggle = async (selection: Job[], pause: boolean, group = false) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const results = await Promise.allSettled(
      selection.map(async (job) => {
        if (!pause && !group && job.resume) await job.resume();
        else await job.setPaused(pause);
        setHeld((before) => {
          const rest = before.filter((id) => id !== job.id);
          return group && pause ? [...rest, job.id] : rest;
        });
      }),
    );
    const failed = selection.filter((_, i) => results[i].status === "rejected");
    if (failed.length)
      setError(
        "Couldn’t " +
          (pause ? "pause " : "resume ") +
          failed.map((job) => job.label).join(", ") +
          ". Try again.",
      );
    setBusy(false);
  };
  const open = useCallback(() => {
    const el = panel.current!;
    // Native light dismissal runs between pointerup and click on the trigger.
    if (dismissing.current) {
      dismissing.current = false;
      if (el.matches(":popover-open")) el.hidePopover();
      return;
    }
    if (el.matches(":popover-open")) return el.hidePopover();
    const target = slot
      .current!.querySelector("button")!
      .getBoundingClientRect();
    el.style.setProperty(
      "--work-center",
      target.left + target.width / 2 + "px",
    );
    el.showPopover();
    el.focus({ preventScroll: true });
  }, []);
  return (
    <div
      className="grow stemSlot"
      ref={slot}
      onPointerDownCapture={(e) => {
        const el = panel.current!;
        dismissing.current =
          !el.contains(e.target as Node) && el.matches(":popover-open");
      }}
      onKeyDownCapture={() => {
        dismissing.current = false;
      }}
      onPointerCancel={() => {
        dismissing.current = false;
      }}
    >
      <BackgroundActivity
        activity={s.stems?.activity}
        decks={s.stems?.decks}
        paused={stems.paused}
        library={library}
        preload={preload}
        vault={vault}
        onOpen={open}
      />
      {vault.visible && <VaultActivity {...vault} />}
      <div
        ref={panel}
        popover="auto"
        role="dialog"
        tabIndex={-1}
        aria-label="Background work"
        className="workPanel"
        onToggle={(event) =>
          showDetails(event.currentTarget.matches(":popover-open"))
        }
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="workHeading">
          <b>Background work</b>
          <button
            type="button"
            data-id="work-all"
            disabled={busy || !(resume.length || available.length)}
            onClick={() =>
              void toggle(
                resume.length ? resume : available,
                !resume.length,
                true,
              )
            }
          >
            {resume.length ? "Resume" : "Pause all"}
          </button>
        </div>
        {jobs.map((job) => (
          <div key={job.id} className="workRow">
            <div>
              {job.id === "vault" ? (
                <button
                  type="button"
                  className="workLink"
                  data-id="work-open-vault"
                  onClick={() => {
                    panel.current!.hidePopover();
                    openVault();
                  }}
                >
                  {job.label} <Icon name="outbound" size={12} />
                </button>
              ) : (
                <b>{job.label}</b>
              )}
              <span className={job.problem ? "bad" : undefined}>
                {job.problem || job.status || "Idle"}
              </span>
            </div>
            {job.canPause && (
              <button
                type="button"
                data-id={"work-" + job.id}
                disabled={busy}
                aria-label={(job.paused ? "Resume " : "Pause ") + job.label}
                onClick={() => void toggle([job], !job.paused)}
              >
                {job.paused ? "Resume" : "Pause"}
              </button>
            )}
          </div>
        ))}
        {error && (
          <div role="alert" className="bad">
            {error}
          </div>
        )}
        <p>
          Pauses started here last until you reopen Selecta. Playback continues.
        </p>
      </div>
    </div>
  );
}
