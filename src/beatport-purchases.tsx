import { useEffect, useRef, useState } from "react";
import { callBP } from "./beatport";
import type { Work } from "./beatport-account";
import { Icon } from "./icons";

type Check = {
  added: number;
  pending?: boolean;
  paused?: boolean;
  unreadable?: number;
};

// Ask only while this panel is mounted. Each mount owns a separate ticket.
// Rust pauses when a set starts and invalidates an old ticket on folder change.
export function usePurchases(
  folder: string | null | undefined,
  reload: () => Promise<void>,
  report: (s: string) => void,
) {
  const [notice, setNotice] = useState({ path: "", message: "", error: false });
  const callbacks = useRef({ reload, report });
  useEffect(() => {
    callbacks.current = { reload, report };
  }, [reload, report]);
  useEffect(() => {
    if (!folder) return;
    const path = folder;
    let closed = false,
      timer: number,
      ticket: number | undefined;
    function stop(id: number) {
      void callBP("purchases_close", { ticket: id }).catch(() => {});
    }
    async function poll() {
      let interval = 4500;
      try {
        if (!ticket) ticket = await callBP<number>("purchases_open");
        if (closed) {
          stop(ticket);
          return;
        }
        const result = await callBP<Check>("purchases_check", { ticket });
        if (closed) return;
        if (result.added) {
          await callbacks.current.reload();
          if (closed) return;
          callbacks.current.report(
            result.added === 1
              ? "Added one purchase"
              : "Added " + result.added.toLocaleString() + " purchases",
          );
        }
        const message = result.paused
          ? "Checks paused"
          : result.pending
            ? "Checking for completed files…"
            : "Watching for purchases";
        if (result.pending) interval = 2300;
        const failed = result.unreadable ?? 0;
        setNotice({
          path,
          message: failed
            ? message +
              " · " +
              (failed === 1
                ? "1 unreadable file"
                : failed.toLocaleString() + " unreadable files")
            : message,
          error: failed > 0,
        });
      } catch (e) {
        if (!closed) setNotice({ path, message: String(e), error: true });
        interval = 12000;
      }
      if (!closed) timer = window.setTimeout(poll, interval);
    }
    void poll();
    return () => {
      closed = true;
      clearTimeout(timer);
      if (ticket) stop(ticket);
    };
  }, [folder]);
  return folder === notice.path
    ? notice
    : { message: "Checking folder…", error: false };
}

export function PurchaseFolder({
  folder,
  notice,
  busy,
  work,
  update,
}: {
  folder?: string | null;
  notice: ReturnType<typeof usePurchases>;
  busy: boolean;
  work: Work;
  update: () => Promise<void>;
}) {
  const configure = (enabled: boolean) =>
    work(async () => {
      await callBP("purchases_folder", { enabled });
      await update();
    });
  return (
    <>
      <h3>Browser purchases</h3>
      <p>
        Choose the folder where your browser saves music. While this window is
        open, Selecta can add finished purchases with a Beatport tag or a
        missing track’s ID. New files start private.
      </p>
      {folder && (
        <div className="bpIncoming" data-id="bp-inbox">
          <span className={notice.error ? "bpWarn" : "bpGreen"} role="status">
            {notice.message}
          </span>
          <code>{folder}</code>
        </div>
      )}
      <div className="bpLine">
        <button
          disabled={busy}
          data-id="bp-inbox-select"
          onClick={() => configure(true)}
        >
          <Icon name="folder" />
          {folder ? "Change…" : "Watch a folder…"}
        </button>
        {folder && (
          <button
            disabled={busy}
            data-id="bp-inbox-off"
            className="bare"
            onClick={() => configure(false)}
          >
            Stop watching
          </button>
        )}
        <button
          className="bare"
          data-id="bp-open-downloads"
          onClick={() => work(() => callBP("open", { page: "downloads" }))}
        >
          My purchases <Icon name="outbound" size={14} />
        </button>
      </div>
      {folder && (
        <small>
          For automatic checks in subfolders, use Music folders in the Library
          menu.
        </small>
      )}
    </>
  );
}
