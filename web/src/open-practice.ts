import { openBrowserProfile } from "./browser-profiles.ts";

async function open() {
  await openBrowserProfile();
  await import("./practice.tsx");
}

void open().catch((error) => {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent =
    "Could not open your profile. Check browser storage and reload. " +
    (error instanceof Error ? error.message : String(error));
  document.getElementById("start")!.replaceChildren(message);
});
