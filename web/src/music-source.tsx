import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { DialogClose, useDismissal } from "../../src/modal";
import { browserMusic } from "../../src/browser-music";
import "./vault.css";

export function musicDialog(
  title: string,
  render: (dialog: HTMLDialogElement) => ReactNode,
) {
  if (document.querySelector("dialog.vault")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "vault";
  dialog.setAttribute("aria-label", title);
  document.body.append(dialog);
  const root = createRoot(dialog);
  dialog.onclose = () => {
    root.unmount();
    dialog.remove();
  };
  root.render(render(dialog));
  dialog.showModal();
}

function MusicSource({
  dialog,
  beatport,
}: {
  dialog: HTMLDialogElement;
  beatport: boolean;
}) {
  const close = () => dialog.close();
  useDismissal(dialog, close);
  return (
    <>
      <header>
        <strong>{beatport ? "Beatport purchases" : "Selecta Cloud"}</strong>
        <DialogClose close={close} />
      </header>
      {beatport ? (
        <>
          <p>
            Choose tracks you’ve downloaded from Beatport. You can play WAV,
            FLAC and MP3 files here.
          </p>
          <p>Beatport Streaming is currently unavailable in Selecta.</p>
        </>
      ) : (
        <p>
          This build only opens local files. Use the hosted DJ app to sign in to
          Selecta Cloud.
        </p>
      )}
      <div>
        <button
          className="primary"
          data-id="source-files"
          onClick={() => {
            close();
            browserMusic.selectaFiles?.();
          }}
        >
          Choose files
        </button>
        {browserMusic.selectaVaultAvailable && (
          <button
            data-id="source-vault"
            onClick={() => {
              dialog.addEventListener(
                "close",
                () => browserMusic.selectaService?.("selecta"),
                { once: true },
              );
              close();
            }}
          >
            Open Selecta Cloud
          </button>
        )}
        {!beatport && (
          <a
            href="https://selecta.basicbit.net/app"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open the hosted DJ app
          </a>
        )}
      </div>
    </>
  );
}

export function openSource(source: "selecta" | "beatport") {
  const beatport = source === "beatport";
  musicDialog(beatport ? "Beatport purchases" : "Selecta Cloud", (dialog) => (
    <MusicSource dialog={dialog} beatport={beatport} />
  ));
}
