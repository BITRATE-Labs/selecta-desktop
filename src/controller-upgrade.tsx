import { useEffect, useState } from "react";
import { send, type Snapshot } from "./api";
import { bindingName } from "./midi-targets";
import { midiModelLabel } from "./midi-models";
import { wire } from "./midi-bindings";
import { withDjs } from "./room-control";
import { Pop } from "./widgets";

type Review = {
  ticket: number;
  model: string;
  port: string;
  changes: {
    target: string;
    native: string | null;
    reverse: boolean;
    status: number;
    number: number;
  }[];
};

export function ControllerUpgrade({
  s,
  ticket,
  close,
}: {
  s: Snapshot;
  ticket: number;
  close: () => void;
}) {
  const [review, show] = useState<Review>();
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const shared = withDjs(s.room);
  const live = shared || s.view.board.decks.some((d) => d.playing);
  useEffect(() => {
    let current = true;
    void send<{ mapping: { upgrade?: Review } }>("midi")
      .then(({ mapping }) => {
        if (current && mapping.upgrade?.ticket === ticket)
          show(mapping.upgrade);
      })
      .catch((e) => {
        if (current) warn(String(e));
      });
    return () => {
      current = false;
    };
  }, [ticket]);
  async function choose(action: "keep_profile" | "use_profile") {
    if (busy) return;
    wait(true);
    try {
      await send("binding", { action, ticket });
      close();
    } catch (e) {
      warn(String(e));
      wait(false);
    }
  }
  if (!review && !error) return null;
  return (
    <Pop
      title={
        review
          ? midiModelLabel(review.model) + " bindings"
          : "Controller bindings"
      }
      close={close}
    >
      {review && (
        <>
          <p>
            Selecta now supports this controller. Your bindings are still
            active.
          </p>
          {review.changes.length > 0 && (
            <div className="controllerChanges">
              <table>
                <thead>
                  <tr>
                    <th>Input</th>
                    <th>Your binding</th>
                    <th>Selecta</th>
                  </tr>
                </thead>
                <tbody>
                  {review.changes.map((c) => (
                    <tr key={c.target}>
                      <td>{wire({ ...c, port: review.port })}</td>
                      <td>
                        {bindingName(c.target)}
                        {c.reverse && " · Reversed"}
                      </td>
                      <td>
                        {c.native
                          ? bindingName(c.native) +
                            (c.native === c.target
                              ? " · Opposite direction"
                              : "")
                          : "Unassigned"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {live && (
            <p>
              Pause playback{shared && " and leave the room"} to switch
              bindings.
            </p>
          )}
          <div className="row">
            <button onClick={close} disabled={busy}>
              Later
            </button>
            <span className="grow" />
            <button
              data-id="keep-bindings"
              disabled={busy}
              onClick={() => void choose("keep_profile")}
            >
              Keep mine
            </button>
            <button
              className="primary"
              data-id="use-bindings"
              disabled={busy || live}
              onClick={() => void choose("use_profile")}
            >
              Use Selecta bindings
            </button>
          </div>
        </>
      )}
      {error && <p className="bad">{error}</p>}
    </Pop>
  );
}

// Wait for a quiet desk before asking. A dismissal leaves the choice in Controllers.
export function ControllerOffer({ s, ready }: { s: Snapshot; ready: boolean }) {
  const [seen, dismiss] = useState<number>();
  const [open, show] = useState<number>();
  const ticket = s.controller_review;
  const idle =
    !!ticket &&
    ready &&
    !s.review &&
    !withDjs(s.room) &&
    !s.controller_aside &&
    !s.view.board.decks.some((d) => d.playing);
  useEffect(() => {
    if (!idle || seen === ticket || open === ticket) return;
    const timer = window.setInterval(() => {
      if (!document.querySelector("dialog[open]")) {
        window.clearInterval(timer);
        show(ticket);
      }
    }, 650);
    return () => window.clearInterval(timer);
  }, [idle, open, seen, ticket]);
  return ticket && idle && open === ticket ? (
    <ControllerUpgrade
      key={ticket}
      ticket={ticket}
      s={s}
      close={() => {
        dismiss(ticket);
        show(undefined);
      }}
    />
  ) : null;
}
