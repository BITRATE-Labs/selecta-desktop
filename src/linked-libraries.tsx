import { useState } from "react";
import { complain, send, type Library, type SourceSummary } from "./api";
import {
  providers,
  providerNames,
  type Progress,
  type Provider,
} from "./music";
import { Icon } from "./icons";
import { Pop } from "./widgets";

type Request = "file" | "folder" | "refresh" | "reopen" | "disconnect";
export function readLinked(
  provider: Provider,
  method: Request,
  otherDrive = false,
) {
  return send<SourceSummary | null>("xml", { provider, method, otherDrive });
}

function describe(summary: SourceSummary, provider: Provider) {
  const plural = (n: number, word: string) =>
    n.toLocaleString() + " " + word + (n === 1 ? "" : "s");
  return [
    plural(summary.records, "track"),
    plural(summary.lists, provider === "serato" ? "crate" : "playlist"),
    summary.missing ? summary.missing.toLocaleString() + " unavailable" : "",
    summary.smart ? plural(summary.smart, "dynamic list") + " skipped" : "",
    summary.skipped ? plural(summary.skipped, "missing reference") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function LinkedLibraries({
  lib,
  progress,
  close,
}: {
  lib: Library;
  progress: Progress;
  close: () => void;
}) {
  const [pending, start] = useState<Provider>();
  const [confirm, ask] = useState<Provider>();
  const [otherDrive, chooseDrive] = useState(false);
  const [error, warn] = useState("");
  const busy = progress.active || !!pending;
  async function run(provider: Provider, method: Request) {
    if (busy) return;
    start(provider);
    warn("");
    ask(undefined);
    try {
      await readLinked(provider, method, otherDrive);
    } catch (e) {
      warn(String(e));
    } finally {
      start(undefined);
    }
  }
  return (
    <Pop title="Serato & VirtualDJ" close={close}>
      <div className="xmlSetup collectionSetup">
        {providers.map((provider) => {
          const saved = lib.catalog?.collections?.[provider];
          const summary = lib.collections?.[provider];
          const name = providerNames[provider];
          const serato = provider === "serato";
          const opening =
            progress.provider === provider || pending === provider;
          const pick = (
            <>
              {serato && (
                <label className="followSource">
                  <input
                    type="checkbox"
                    checked={otherDrive}
                    onChange={(e) => chooseDrive(e.target.checked)}
                    disabled={busy}
                  />
                  Music is on another drive or in a backup folder
                </label>
              )}
              <div className="line">
                {serato && (
                  <button
                    disabled={busy}
                    data-id="serato-folder"
                    onClick={() => run(provider, "folder")}
                  >
                    <Icon name="folder" />
                    Choose folder…
                  </button>
                )}
                <button
                  disabled={busy}
                  data-id={provider + "-file"}
                  onClick={() => run(provider, "file")}
                >
                  {serato
                    ? "Choose crate or database…"
                    : "Choose database.xml…"}
                </button>
              </div>
            </>
          );
          return (
            <section
              key={provider}
              className="sourceStatus"
              data-id={provider + "-status"}
            >
              <div className="sourceTitle">
                <Icon name={saved ? "library" : "folder"} size={19} />
                <div>
                  <strong>{name}</strong>
                  <p data-id={provider + "-count"}>
                    {opening
                      ? "Opening…"
                      : summary
                        ? describe(summary, provider)
                        : saved
                          ? "Last saved tracks · Refresh to reopen the collection"
                          : serato
                            ? "Open the _Serato_ folder, a single crate or a closed library database."
                            : "Open database.xml with its MyLists or Playlists folder beside it."}
                  </p>
                </div>
                {saved && (
                  <button
                    disabled={busy}
                    data-id={provider + "-refresh"}
                    onClick={() => run(provider, "refresh")}
                  >
                    <Icon name="reset" />
                    Refresh
                  </button>
                )}
              </div>
              {saved ? (
                <div>
                  <p className="sourcePath">{saved.link.file}</p>
                  {saved.volume && (
                    <p className="sourcePath">Music · {saved.volume}</p>
                  )}
                  <details>
                    <summary>Change library</summary>
                    {pick}
                    {confirm === provider ? (
                      <div className="line">
                        <span>
                          Remove this link and its imported cues from the
                          browser?
                        </span>
                        <button disabled={busy} onClick={() => ask(undefined)}>
                          Cancel
                        </button>
                        <button
                          data-id={provider + "-confirm"}
                          disabled={busy}
                          onClick={() => run(provider, "disconnect")}
                        >
                          Remove link
                        </button>
                      </div>
                    ) : (
                      <button
                        className="bare"
                        data-id={provider + "-remove"}
                        disabled={busy}
                        onClick={() => ask(provider)}
                      >
                        Remove link…
                      </button>
                    )}
                  </details>
                </div>
              ) : (
                pick
              )}
            </section>
          );
        })}
        {progress.active && progress.provider && (
          <div className="line">
            <progress
              value={progress.total ? progress.completed : undefined}
              max={Math.max(1, progress.total)}
            />
            <button
              disabled={progress.cancel}
              onClick={() => send("cancel_import").catch(complain)}
            >
              Cancel
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="bad">
            {error}
          </p>
        )}
        <p>
          Selecta checks linked libraries when it opens. Your cues and playlist
          changes stay in Selecta. The original files are read-only.
        </p>
      </div>
    </Pop>
  );
}
