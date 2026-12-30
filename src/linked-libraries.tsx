import { useState } from "react";
import { browserMusic } from "./browser-music";
import { complain, send, type Library, type SourceSummary } from "./api";
import {
  providers,
  providerNames,
  type Progress,
  type Provider,
} from "./music";
import { Icon } from "./icons";
import { Pop } from "./widgets";

type Request =
  | "check"
  | "detected"
  | "find"
  | "file"
  | "folder"
  | "refresh"
  | "reopen"
  | "disconnect";
export function readLinked(
  provider: Provider,
  method: Request,
  otherDrive = false,
) {
  return send<SourceSummary | null>("xml", { provider, method, otherDrive });
}

function describe(summary: SourceSummary, provider: Provider | "rekordbox") {
  const plural = (n: number, word: string) =>
    n.toLocaleString() + " " + word + (n === 1 ? "" : "s");
  return [
    plural(summary.records, "track"),
    provider === "serato"
      ? summary.lists.toLocaleString() +
        (summary.lists === 1 ? " crate" : " crates and sets")
      : plural(summary.lists, "playlist"),
    summary.missing ? summary.missing.toLocaleString() + " unavailable" : "",
    summary.smart ? plural(summary.smart, "dynamic list") + " skipped" : "",
    summary.skipped ? plural(summary.skipped, "missing reference") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const hints: Record<Provider, string> = {
  serato: "",
  virtualdj: "database.xml",
  traktor: "collection.nml",
  engine: "m.db",
  usb: "export.pdb or exportLibrary.db",
  mixxx: "mixxxdb.sqlite",
  mediamonkey: "MM5.DB or MM.DB",
  djay: "MediaLibrary.db or CSV",
  itunes: "XML export",
  musicbee: "XML export",
};
export function LinkedLibraries({
  openRekordbox,
  lib,
  progress,
  close,
}: {
  openRekordbox: () => void;
  lib: Library;
  progress: Progress;
  close: () => void;
}) {
  const [pending, start] = useState<Provider>();
  const [confirm, ask] = useState<Provider>();
  const [otherDrive, chooseDrive] = useState(false);
  const [error, warn] = useState<{ provider: Provider; message: string }>();
  const busy = progress.active || !!pending;
  const browser = !!browserMusic.selectaFiles;
  async function run(provider: Provider, method: Request) {
    if (busy) return;
    start(provider);
    warn(undefined);
    ask(undefined);
    try {
      await readLinked(provider, method, otherDrive);
    } catch (e) {
      warn({ provider, message: String(e) });
    } finally {
      start(undefined);
    }
  }
  return (
    <Pop title="Music libraries" close={close}>
      <div className="xmlSetup collectionSetup">
        {!browser && (
          <section className="sourceStatus">
            <div className="sourceTitle">
              <Icon name="library" size={19} />
              <div>
                <strong>Rekordbox</strong>
                <p>
                  {lib.native
                    ? describe(lib.native, "rekordbox")
                    : lib.catalog?.linked
                      ? "Linked"
                      : ""}
                </p>
              </div>
              <button disabled={busy} onClick={openRekordbox}>
                Manage…
              </button>
            </div>
          </section>
        )}
        {providers
          .filter((key) => !browser || key === "virtualdj")
          .sort(
            (a, b) =>
              Number(!!lib.catalog?.collections?.[b]) -
              Number(!!lib.catalog?.collections?.[a]),
          )
          .map((provider) => {
            const saved = lib.catalog?.collections?.[provider];
            const summary = lib.collections?.[provider];
            const name = providerNames[provider];
            const serato = provider === "serato";
            const opening =
              progress.provider === provider || pending === provider;
            const pick = (
              <>
                {serato && (
                  <p>
                    Choose the <b>_Serato_</b> folder
                  </p>
                )}
                {serato && (
                  <label className="followSource">
                    <input
                      type="checkbox"
                      checked={otherDrive}
                      onChange={(e) => chooseDrive(e.target.checked)}
                      disabled={busy}
                    />
                    Music is on another drive
                  </label>
                )}
                {browser && (
                  <p>
                    Choose your VirtualDJ folder for playlists and history, or
                    select database.xml and individual lists. Add your music
                    files separately. Selecta matches them by file name and
                    size.
                  </p>
                )}
                <div className="line">
                  {browser && (
                    <button
                      className="primary"
                      disabled={busy}
                      data-id="virtualdj-folder"
                      onClick={() => run(provider, "folder")}
                    >
                      <Icon name="folder" />
                      Choose VirtualDJ folder…
                    </button>
                  )}
                  {serato && (
                    <button
                      disabled={busy}
                      data-id="serato-folder"
                      onClick={() => run(provider, "folder")}
                    >
                      <Icon name="folder" />
                      Choose _Serato_ folder…
                    </button>
                  )}
                  <button
                    disabled={busy}
                    data-id={provider + "-file"}
                    onClick={() => run(provider, "file")}
                  >
                    {serato
                      ? "Choose one crate or database…"
                      : provider === "virtualdj"
                        ? browser
                          ? "Choose files…"
                          : "Choose database.xml…"
                        : "Choose file…"}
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
                            ? "Saved copy"
                            : hints[provider]}
                    </p>
                  </div>
                  {!saved && !serato && !browser && pick}
                  {!saved && serato && (
                    <button
                      className="primary"
                      disabled={busy}
                      data-id="serato-find"
                      onClick={() => run(provider, "find")}
                    >
                      Find my crates
                    </button>
                  )}
                  {saved && !browser && (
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
                {browser && !saved && pick}
                {browser && saved && (
                  <p>
                    Choose your folder or files again to refresh the saved copy
                    in this browser profile.
                  </p>
                )}
                {saved ? (
                  <div>
                    <details>
                      <summary>
                        {browser
                          ? "Refresh or remove library"
                          : "Change library"}
                      </summary>
                      <p className="sourcePath">{saved.link.file}</p>
                      {saved.volume && (
                        <p className="sourcePath">Music · {saved.volume}</p>
                      )}

                      {pick}
                      {confirm === provider ? (
                        <div className="line">
                          <span>Remove this link and its imported cues?</span>
                          <button
                            disabled={busy}
                            onClick={() => ask(undefined)}
                          >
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
                ) : serato ? (
                  <details>
                    <summary>Choose location</summary>
                    {pick}
                  </details>
                ) : null}
                {error?.provider === provider && (
                  <p role="alert" className="bad">
                    {error.message}
                  </p>
                )}
                {progress.active && progress.provider === provider && (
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
              </section>
            );
          })}
      </div>
    </Pop>
  );
}
