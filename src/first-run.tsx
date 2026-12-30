import { deskInvite } from "./room-link";
import { FeatureSteps, hasFeatureSteps } from "./feature-steps";
import { localStorage } from "./window-storage.ts";
import { providers, providerNames } from "./music";
import { AnalyticsPreferences } from "./analytics-ui";
import {
  SetupCue,
  DeckButtons,
  ExpressSetup,
  FirstTrack,
  type SetupTransport,
} from "./setup-style";
import { LoadOptions, PickupSettings } from "./pickup-settings";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { send, type Library, type Snapshot, type Midi } from "./api";
import { callBP, type Activity } from "./beatport";
import { setSettings } from "./settings-store";
import { NameStep, saveName } from "./name-step";
import { Pop } from "./widgets";
import { SelectaMark } from "./selecta-mark";
import { candidateBuild } from "./flags";
import { ThemeChoice } from "./theme";
import { Icon, type Glyph } from "./icons";
import { useChoices } from "./control-choices";
import { startChoice } from "./start-choice";
import { DeckDemo, LoadingDemo } from "./setup-demo";
import "./first-run.css";

export type SetupTool =
  "audio" | "midi" | "music" | "xml" | "linked-libraries" | "beatport";
export const desktopSetup = "__TAURI_INTERNALS__" in window;
const key = "selecta-setup-v1";
// Read before the layout effect writes the new profile's initial presets.
export function setupHistory() {
  try {
    return {
      seen: !!localStorage.getItem(key),
      previousLayout: !!localStorage.getItem("selecta-desktop.desk.2.preset"),
    };
  } catch {
    return { seen: true };
  }
}
export function finishSetup() {
  try {
    localStorage.setItem(key, "done");
  } catch {
    /* preferences unavailable */
  }
}

type SetupProps = {
  s: Snapshot;
  lib: Library;
  transport: SetupTransport;
  step: "welcome" | 1 | 2;
  next: (step: 1 | 2) => void;
  open: (tool: SetupTool) => void;
  finish: () => void;
};

function speakerStatus(audio: Snapshot["audio"]) {
  if (!audio.running || audio.continuing) return "Output unavailable";
  return audio.choice.main || audio.detail || "Default output";
}

function rekordboxStatus(lib: Library) {
  if (lib.native || lib.catalog?.linked) return "Linked";
  if (lib.discovery?.database || lib.discovery?.files.length)
    return "Library detected";
  return "";
}

function Connections({ s, lib, open }: Pick<SetupProps, "s" | "lib" | "open">) {
  const [vault, showVault] = useState(false);
  const [controller, device] = useState("Checking inputs…");
  const [signed, account] = useState<boolean>();
  useEffect(() => {
    let current = true;
    const read = () =>
      void send<Midi>("midi").then(
        (m) => {
          if (current)
            device(
              m.profile.stopped
                ? "Disconnected"
                : m.profile.device ||
                    (m.ports.length
                      ? "Choose an input"
                      : "No controller detected"),
            );
        },
        () => {
          if (current) device("Check MIDI settings");
        },
      );
    read();
    const timer = setInterval(read, 2500);
    void callBP<Activity>("status").then(
      (r) => {
        if (current) account(r.account.signed);
      },
      () => {},
    );
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, []);

  const row = (
    tool: SetupTool,
    icon: Glyph,
    label: string,
    status: string,
    action: string,
  ) => (
    <button type="button" className="setupRow" onClick={() => open(tool)}>
      <Icon name={icon} size={22} />
      <span>
        <strong>{label}</strong>
        {status && <small>{status}</small>}
      </span>
      <span>
        {action}
        <Icon name="arrow" />
      </span>
    </button>
  );
  const collections = providers
    .filter((k) => lib.collections?.[k])
    .map((k) => providerNames[k]);

  return (
    <div className="setupConnections">
      {vault && <FeatureSteps setup close={() => showVault(false)} />}
      {row(
        "audio",
        "speaker",
        "Speakers",
        speakerStatus(s.audio),
        "Check audio",
      )}
      {row("midi", "midi", "Controller", controller, "Configure")}
      {row(
        "music",
        "folder",
        "Music folders",
        lib.songs.length
          ? lib.songs.length.toLocaleString() + " tracks in your library"
          : "",
        "Add music",
      )}
      {row("xml", "linkedList", "Rekordbox", rekordboxStatus(lib), "Open")}
      {row(
        "linked-libraries",
        "library",
        "Music libraries",
        collections.length ? collections.join(", ") + " linked" : "",
        "Open",
      )}
      {row(
        "beatport",
        "cloud",
        "Beatport",
        signed ? "Signed in" : "",
        signed ? "Open" : "Connect",
      )}
      {!deskInvite(location.hash) && hasFeatureSteps(true) && (
        <button
          type="button"
          className="setupRow"
          data-id="setup-vault"
          onClick={() => showVault(true)}
        >
          <Icon name="cloud" size={22} />
          <span>
            <strong>Vault</strong>
            <small>Choose what to sync</small>
          </span>
          <span>
            Review
            <Icon name="arrow" />
          </span>
        </button>
      )}
    </div>
  );
}

function Loading() {
  const choices = useChoices();
  return (
    <>
      <LoadingDemo {...startChoice(choices)} mute={choices.mute} />
      <LoadOptions wizard />
    </>
  );
}

const pages = [
  "Which button goes above Play?",
  "When you load the next track",
  "When you double-click a track",
  "What should CUE do on your controller?",
  "Check your setup",
];
const last = pages.length;

function Progress({ page }: { page: number }) {
  return (
    <div className="setupProgress">
      <span id="setup-progress">
        Step {page} of {pages.length}
      </span>
      <span aria-hidden="true">
        {pages.map((label, index) => (
          <i key={label} className={index < page ? "complete" : undefined} />
        ))}
      </span>
    </div>
  );
}

type Navigation = {
  page: number;
  go: (page: number) => void;
  finish: () => void;
};

function NavigationButtons({ page, go, finish }: Navigation) {
  return (
    <div className="setupControls">
      {page !== last && (
        <button type="button" className="bare" onClick={finish}>
          Skip setup
        </button>
      )}
      <span />
      {page === 0 ? (
        <ThemeChoice />
      ) : (
        <>
          <button type="button" onClick={() => go(page - 1)}>
            <Icon name="arrow" reverse />
            Back
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => (page === last ? finish() : go(page + 1))}
          >
            {page === last ? "Open decks" : "Continue"}
            <Icon name="arrow" />
          </button>
        </>
      )}
    </div>
  );
}

function SetupEntry({
  s,
  transport,
  finish,
  go,
}: Pick<SetupProps, "s" | "transport"> & Omit<Navigation, "page">) {
  return (
    <>
      <div className="setupGuide">
        <div>
          <h3 tabIndex={-1}>Selecta setup wizard</h3>
          <p>See what each button does and choose how your decks work.</p>
          <button
            type="button"
            className="primary"
            data-id="setup-wizard"
            onClick={() => go(1)}
          >
            Start wizard <Icon name="arrow" />
          </button>
        </div>
        <DeckDemo snap />
      </div>
      <div className="setupExpress">
        <h4>Express setup</h4>
        <small>Choose a preset to open the decks now.</small>
      </div>
      <ExpressSetup s={s} transport={transport} finish={finish} />
      <AnalyticsPreferences expanded />
    </>
  );
}

function WizardPage({
  page,
  go,
  s,
  transport,
  lib,
  open,
  finish,
}: SetupProps & Navigation) {
  switch (page) {
    case 0:
      return <SetupEntry s={s} transport={transport} finish={finish} go={go} />;
    case 1:
      return <DeckButtons transport={transport} />;
    case 2:
      return <Loading />;
    case 3:
      return <FirstTrack s={s} />;
    case 4:
      return (
        <>
          <SetupCue s={s} />
          <PickupSettings wizard />
          <button
            type="button"
            className="bare setupSkipController"
            onClick={() => go(last)}
          >
            No controller? Skip this step
          </button>
        </>
      );
    default:
      return <Connections s={s} lib={lib} open={open} />;
  }
}

function Wizard(props: SetupProps) {
  // Opening a connection dialog unmounts this one. The parent remembers to
  // return to Connections, even when a DJ visits more than one tool.
  const { step, next, finish } = props;
  const [customize, move] = useState(0);
  const page = step === 2 ? last : customize;
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    body.current?.querySelector("h3")?.focus();
  }, [page]);

  function go(index: number) {
    if (index === last) next(2);
    else {
      move(index);
      if (step === 2) next(1);
    }
  }

  return (
    <Pop
      title="Customize Selecta"
      dismissal="explicit"
      close={finish}
      heading={
        <>
          <h2>Customize Selecta</h2>
          {page > 0 && <Progress page={page} />}
        </>
      }
    >
      <div className="firstRun">
        <div className="setupPage" key={page} ref={body}>
          {page > 0 && (
            <h3 tabIndex={-1} aria-describedby="setup-progress">
              {pages[page - 1]}
            </h3>
          )}
          <WizardPage {...props} page={page} go={go} />
        </div>
        <NavigationButtons page={page} go={go} finish={finish} />
      </div>
    </Pop>
  );
}

function DeckWorkflow({
  count: visible,
  select,
}: {
  count?: number;
  select: (n: number) => void;
}) {
  return (
    <fieldset className="deckPresets">
      <legend>How many decks do you mix with?</legend>
      {[2, 4].map((count) => (
        <label key={count}>
          <input
            type="radio"
            name="setup-decks"
            aria-label={count + " decks"}
            data-id={"setup-decks-" + count}
            checked={visible === count}
            onChange={() => select(count)}
          />
          <strong>{count} decks</strong>
        </label>
      ))}
    </fieldset>
  );
}

export function FirstRun(props: SetupProps) {
  const { step, finish, next } = props;
  const [count, select] = useState<number>();
  const saveWorkflow = () => {
    if (count)
      setSettings({ "view.deckCount": count, "room.joinDecks": String(count) });
  };
  if (step === "welcome")
    return (
      <Pop
        title="Welcome to Selecta"
        dismissal="explicit"
        close={finish}
        heading={
          <h2 className="welcomeHeading">
            <span>{candidateBuild() ? "Candidate build" : "Welcome to"}</span>{" "}
            <strong>
              <SelectaMark />
              Selecta
            </strong>
          </h2>
        }
      >
        <NameStep
          done={() => {
            saveWorkflow();
            finish();
          }}
          customize={(name) => {
            saveWorkflow();
            saveName(name);
            next(1);
          }}
        >
          <DeckWorkflow count={count} select={select} />
        </NameStep>
      </Pop>
    );

  return <Wizard {...props} />;
}
