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
  serato: "Brings your crates, cues, loops and played sets",
  virtualdj: "database.xml beside MyLists or Playlists",
  traktor: "collection.nml in your Traktor folder",
  engine: "Engine Library / Database2 / m.db on your computer or drive",
  usb: "PIONEER / rekordbox / export.pdb or an unencrypted exportLibrary.db",
  mixxx: "mixxxdb.sqlite in your Mixxx folder",
  mediamonkey: "MM5.DB or MM.DB",
  djay: "MediaLibrary.db or an exported playlist CSV",
  itunes: "Export your library as XML",
  musicbee: "iTunes-compatible library XML",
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
                    : "Desktop collection or XML export"}
              </p>
            </div>
            <button disabled={busy} onClick={openRekordbox}>
              Manage…
            </button>
          </div>
        </section>
        {[...providers]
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
                    Choose the <b>_Serato_</b> folder. It is usually in your
                    Music folder, or at the top of the drive with your music.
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
                        ? "Choose database.xml…"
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
                            ? "Last saved tracks · Refresh to reopen the collection"
                            : hints[provider]}
                    </p>
                  </div>
                  {!saved && !serato && pick}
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
                    <details>
                      <summary>Change library</summary>
                      <p className="sourcePath">{saved.link.file}</p>
                      {saved.volume && (
                        <p className="sourcePath">Music · {saved.volume}</p>
                      )}

                      {pick}
                      {confirm === provider ? (
                        <div className="line">
                          <span>
                            Remove this link and its imported cues from the
                            browser?
                          </span>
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
                    <summary>My library is somewhere else</summary>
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
        <p>
          Selecta checks linked libraries when it opens. Your cues and playlist
          changes stay in Selecta. The original files are read-only.
        </p>
      </div>
    </Pop>
  );
}
