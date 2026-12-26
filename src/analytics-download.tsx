import { createRoot } from "react-dom/client";
import { AnalyticsPreferences, analyticsConfigured } from "./analytics-ui";
import { activate, download } from "./analytics-runtime";
const root = document.getElementById("usage-preferences");
if (analyticsConfigured && root) {
  activate("download");
  createRoot(root).render(<AnalyticsPreferences />);
  document.addEventListener("click", (e) => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    const href = e.target.closest("a")?.pathname;
    if (href?.endsWith("-Setup.exe") || href?.endsWith("/Selecta-win-x64.zip"))
      download(href.endsWith(".zip"));
  });
}
