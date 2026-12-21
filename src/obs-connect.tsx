import { useEffect, useState, useRef } from "react";
import { send } from "./api";
import "./obs-connect.css";

type Venue = "simple" | "orbit";
type Status = {
  collection: string | null;
  remember: boolean;
  reconnect: boolean;
  port: number;
  restoreStage?: boolean | null;
};
type Output = {
  enabled: boolean;
  url?: string;
  clients?: number;
  connected?: boolean;
};
type Setup = {
  scene: string;
  collection: string;
  adopt?: Record<string, string>;
  desktop?: boolean;
  scaled?: boolean;
};
const control = <T,>(action: string, params: Record<string, unknown> = {}) =>
  send<T>("obs_control", { action, ...params });

export async function reconnectObs(): Promise<void> {
  const startup = await control<Status>("startup");
  if (startup.restoreStage == null) return;
  await Promise.all([
    send("obs", { enable: true }),
    startup.restoreStage
      ? send<Output>("stage", { enable: true }).then(async (stage) => {
          window.dispatchEvent(new Event("stage-change"));
          if (stage.url) await control("refreshStage", { base: stage.url });
        })
      : undefined,
  ]);
}

export function ObsConnect({ venue }: { venue: Venue }) {
  return <ConnectionPanel key={venue} venue={venue} />;
}
function ConnectionPanel({ venue }: { venue: Venue }) {
  const [status, setStatus] = useState<Status>();
  const [stage, setStage] = useState<Output>();
  const [master, setMaster] = useState<Output>();
  const [port, setPort] = useState("4455");
  const password = useRef<HTMLInputElement>(null);
  const [remember, setRemember] = useState(false);
  const [reconnect, setReconnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Setup>();
  const [audioOnly, setAudioOnly] = useState(false);
  const [image, setImage] = useState("");
  const first = useRef(true);
  const name = venue === "simple" ? "ESRR" : "Orbit";

  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let timer: number;
    async function refresh() {
      try {
        const [current, screen, audio] = await Promise.all([
          control<Status>("status"),
          send<Output>("stage"),
          send<Output>("obs"),
        ]);
        if (stopped) return;
        setStatus(current);
        setStage(screen);
        setMaster(audio);
        if (first.current) {
          first.current = false;
          setRemember(current.remember);
          setReconnect(current.reconnect);
          setPort(String(current.port));
        }
      } catch (e) {
        if (!stopped) {
          setStatus(undefined);
          setError(String(e));
        }
      } finally {
        if (!stopped) timer = window.setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [busy]);
  const collection = status?.collection;
  useEffect(() => {
    setImage("");
    setReport(undefined);
  }, [collection]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function connect() {
    const input = password.current;
    if (!input) return;
    const pending = control<Status>("connect", {
      port: Number(port),
      password: input.value,
      remember,
      reconnect: remember && reconnect,
    });
    input.value = "";
    return pending.then(setStatus);
  }
  async function setup(onlyAudio: boolean, adopt?: Setup["adopt"]) {
    setReport(undefined);
    setImage("");
    setAudioOnly(onlyAudio);
    const audio = await send<Output>("obs", { enable: true });
    setMaster(audio);
    let stageUrl: string | undefined;
    if (!onlyAudio) {
      const screen = await send<Output>("stage", { enable: true });
      setStage(screen);
      window.dispatchEvent(new Event("stage-change"));
      if (!screen.url) throw Error("Start Stage before adding this venue.");
      stageUrl = screen.url + "?live=" + venue;
    }
    setReport(
      await control<Setup>("setup", {
        venue,
        collection,
        adopt,
        audioOnly: onlyAudio,
        audio: audio.url,
        stage: stageUrl,
      }),
    );
  }
  return (
    <section className="obsConnect" data-id="obs-connect" aria-busy={busy}>
      <div className="obsConnectRow" role="status">
        <strong className={collection ? "obsOnline" : ""}>
          {collection ? "OBS connected · " + collection : "OBS disconnected"}
        </strong>
        <span>
          Stage · {stage?.enabled ? (stage.clients ?? 0) + " clients" : "off"}
        </span>
        <span>
          Master ·{" "}
          {master?.connected
            ? "connected"
            : master?.enabled
              ? "waiting"
              : "off"}
        </span>
      </div>
      {collection ? (
        <>
          <div className="obsConnectRow">
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run(() => setup(false))}
            >
              Add to OBS / repair · {name}
            </button>
            <button disabled={busy} onClick={() => void run(() => setup(true))}>
              Audio only
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setImage("");
                  setImage(
                    (await control<{ image: string }>("preview", { venue }))
                      .image,
                  );
                })
              }
            >
              Check OBS picture
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setStatus(await control<Status>("disconnect")),
                )
              }
            >
              Disconnect
            </button>
          </div>
          <p>
            Setup adds sources to Selecta · {name}. Switch scenes in OBS.
            Disconnect leaves both outputs running.
          </p>
          {report?.adopt ? (
            <div className="obsConnectRow obsWarning">
              <span>
                {report.collection} already contains{" "}
                {Object.keys(report.adopt).join(", ")}. Allow Selecta to manage
                these items?{" "}
                {audioOnly
                  ? ""
                  : "This can switch an existing Browser Source to live visuals and fit it to the canvas. "}
                Changes may affect a live scene.
              </span>
              <button
                disabled={busy}
                onClick={() => void run(() => setup(audioOnly, report.adopt))}
              >
                Use existing items
              </button>
              <button disabled={busy} onClick={() => setReport(undefined)}>
                Cancel
              </button>
            </div>
          ) : (
            report && (
              <div role="status">
                <p>
                  {report.scene} is set up for{" "}
                  {audioOnly ? "master audio" : "Stage and master audio"}. Check
                  the picture and meters in OBS.
                </p>
                {report.scaled && (
                  <p className="obsWarning">
                    OBS will scale {name}. Match the canvas and output to{" "}
                    {venue === "orbit" ? "1920 × 1080" : "1280 × 720"} for pixel
                    alignment.
                  </p>
                )}
                <p className={report.desktop ? "obsWarning" : ""}>
                  {report.desktop ? "Desktop capture detected. " : ""}Check that
                  Desktop Audio is not capturing the same mix twice.
                </p>
              </div>
            )
          )}
          {image && (
            <figure>
              <img
                src={image}
                alt={name + " Browser Source snapshot from OBS"}
              />
              <figcaption>
                OBS source snapshot · {name}{" "}
                <button onClick={() => setImage("")}>Close picture</button>
              </figcaption>
            </figure>
          )}
        </>
      ) : (
        <>
          <p>
            In OBS, open Tools &gt; WebSocket Server Settings. Enable the server
            and authentication, then enter the local server details.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await connect();
              });
            }}
          >
            <div className="obsConnectRow">
              <label>
                Port{" "}
                <input
                  type="number"
                  min="1024"
                  max="65535"
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
              <label>
                Password{" "}
                <input
                  ref={password}
                  type="password"
                  autoComplete="off"
                  placeholder={status?.remember ? "Saved password" : ""}
                  required={!status?.remember || Number(port) !== status.port}
                />
              </label>
              <button className="primary" disabled={busy}>
                Connect OBS
              </button>
            </div>
            <div className="obsConnectRow">
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => {
                    setRemember(e.target.checked);
                    if (!e.target.checked) setReconnect(false);
                  }}
                />{" "}
                Remember in Windows Credential Manager
              </label>
              <label>
                <input
                  type="checkbox"
                  disabled={!remember}
                  checked={reconnect}
                  onChange={(e) => setReconnect(e.target.checked)}
                />{" "}
                Reconnect and restore outputs on launch
              </label>
            </div>
          </form>
        </>
      )}
      {status?.remember && (
        <div className="obsConnectRow">
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setStatus(await control<Status>("forget"));
                setRemember(false);
                setReconnect(false);
              })
            }
          >
            Forget password
          </button>
          {status.reconnect && <span>Reconnect on launch enabled</span>}
        </div>
      )}
      {error && (
        <p role="alert" className="obsWarning">
          {error}
        </p>
      )}
    </section>
  );
}
