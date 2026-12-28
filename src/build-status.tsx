import { version } from "../package.json";
import { developmentBuild, installation } from "./flags";
import { Icon } from "./icons";
import "./build-status.css";

export function DevelopmentBanner() {
  if (!developmentBuild()) return null;
  return (
    <div className="devBanner" data-id="development-build">
      Development build <span>·</span> Selecta {version}
    </div>
  );
}

const label = () => (installation() === "portable" ? "Portable" : "Installed");

export function InstallStatus({ open }: { open: () => void }) {
  const type = installation();
  if (!type) return null;
  const hint = label() + " · Version and data folder";
  return (
    <button
      type="button"
      className="bare installStatus"
      data-id="install-status"
      aria-label={hint}
      aria-haspopup="dialog"
      data-hint={hint}
      onClick={open}
    >
      <Icon name={type === "portable" ? "folder" : "computer"} size={14} />
      <span>{label()}</span>
    </button>
  );
}

export function DataLocation({ path }: { path?: string }) {
  if (!installation() || !path) return null;
  return (
    <details className="dataLocation" data-id="data-location">
      <summary>
        {label()}
        {developmentBuild() ? " · Development build" : ""} · Data folder
      </summary>
      <p>
        {installation() === "portable"
          ? "Keep this folder when you move Selecta. It contains your playlists and settings."
          : "This copy keeps your playlists and settings in your Windows profile."}
      </p>
      <code data-agent-secret dir="auto">
        {path}
      </code>
    </details>
  );
}
