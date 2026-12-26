// Send one authenticated Tauri request with the File objects attached. Wry
// expects the text envelope. Only WebView2 can resolve the attachments.
// This script runs at document creation, before any page scripts.
(() => {
  if (window !== window.top || !__LOCAL_ORIGINS__.includes(location.origin)) return;
  const view = window.chrome?.webview;
  if (!view?.postMessageWithAdditionalObjects) return;
  const post = view.postMessageWithAdditionalObjects.bind(view);
  const stringify = JSON.stringify;
  const key = __INVOKE_KEY__;
  Object.defineProperty(window, "selectaImportFiles", {
    value(files, ticket, playlist = false) {
      const { transformCallback, unregisterCallback } = window.__TAURI_INTERNALS__;
      return new Promise((resolve, reject) => {
        const callback = transformCallback(result => {
          unregisterCallback(error);
          resolve(result);
        }, true);
        const error = transformCallback(reason => {
          unregisterCallback(callback);
          reject(reason);
        }, true);
        try {
          post(stringify({
            cmd: "request",
            callback,
            error,
            payload: { req: { cmd: "drop_files", ticket, playlist } },
            __TAURI_INVOKE_KEY__: key,
          }), files);
        } catch {
          unregisterCallback(callback);
          unregisterCallback(error);
          reject(new Error("Drop audio files from File Explorer."));
        }
      });
    },
  });
})();
