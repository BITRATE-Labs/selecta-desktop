// The installed WebView directory moves with the profile. Keep the old keys
// intact for rollback, but never resurrect an option after a user clears it.
export function upgradePreferences(store: Storage) {
  const complete = "selecta-desktop.imported-v1";
  if (store.getItem(complete)) return;
  const keys: Record<string, string> = {
    "second-rise.desk.2": "selecta-desktop.desk.2",
    "second-rise.browser.2": "selecta-desktop.browser.2",
    "second-rise.recording-format": "selecta-desktop.recording-format",
    "second-rise.selecta.last": "selecta-desktop.service.last",
    "rise-room-name": "selecta-room-name",
    "rise.monitor.v1": "selecta.monitor.v1",
    "rise.text.v1": "selecta.text.v1",
    "rise.vrdex.profile.v1": "selecta.vrdex.profile.v1",
    "rise.vrdex.pictures.v1": "selecta.vrdex.pictures.v1",
  };
  const driver = "rise.asio.output.v1.";
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(driver))
      keys[key] = "selecta.asio.output.v1." + key.slice(driver.length);
  }
  for (const [oldKey, newKey] of Object.entries(keys)) {
    const v = store.getItem(oldKey);
    if (v !== null && store.getItem(newKey) === null) store.setItem(newKey, v);
  }
  store.setItem(complete, "1");
}

if (typeof window !== "undefined") {
  try {
    upgradePreferences(window.localStorage);
  } catch (error) {
    // A blocked or full WebView store must not prevent the mixer opening.
    console.warn("Could not import all desktop preferences", error);
  }
}
