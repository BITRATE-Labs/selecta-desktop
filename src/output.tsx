import { mayEditMixer } from "./room-control";
import { AutoGain } from "./auto-gain";
import { Strip } from "./output-strip";
export { Reduction, riderStatus } from "./output-strip";

import { act, issue, slide, type Snapshot, type Tone } from "./api";
import { Icon } from "./icons";
import { basePoints, Graphic, Spectrum } from "./sound-curve";
import "./output.css";

import { monitoringCue } from "./api";

export type Bus = "master" | "phones";
const bands = ["low", "mid", "high"] as const;
const flat: Tone = { low: 0, mid: 0, high: 0 };
export function OutputPanel({ s, tab }: { s: Snapshot; tab: Bus }) {
  const { board, phones, levels } = s.view;

  const m = board.output;
  const master = tab === "master";
  const cueActive = monitoringCue(s);
  const group = s.room?.group;
  const blocked = master && !mayEditMixer(s);
  const disabled = !!s.review || !!blocked;
  const send = (op: string) => (value: number) =>
    slide(0, board.decks[0], op, value);
  const eq = (master ? m?.eq : phones.eq) ?? flat;
  const local = (i: number, value: number) =>
    issue("phones", { op: "eq", band: i, value }, "phone-tone-" + i);
  const legacy = master && (!m || m.legacy);
  return (
    <section
      role="tabpanel"
      id={tab + "-panel"}
      aria-labelledby={tab + "-tab"}
      className={"outputPanel" + (master && !legacy ? " fullBus" : "")}
    >
      {legacy ? (
        <p>No master effects in this recording</p>
      ) : (
        <>
          {master && !s.review && (blocked || group) && (
            <p>
              {blocked
                ? "Take a deck to adjust the room mix."
                : "Everyone hears these changes."}
            </p>
          )}
          {!master && !!group && (
            <p>Only you hear this {cueActive ? "headphone" : "speaker"} EQ.</p>
          )}
          <div className="soundStrip">
            <fieldset disabled={disabled} className="toneColumn">
              <Spectrum
                key={tab + String(cueActive)}
                dynamics={master && m?.multiband ? levels.bands : undefined}
                phones={!master && cueActive}
                speakers={!master && !cueActive}
              />
              <div className="eqHeader">
                <h3>Equalizer</h3>
                <div
                  className="busChoices"
                  role="group"
                  aria-label="Equalizer bands"
                >
                  {[3, 8].map((n) => (
                    <button
                      key={n}
                      data-id={"eq-mode-" + n}
                      aria-pressed={!!eq.graphic === (n === 8)}
                      onClick={() =>
                        master
                          ? act(0, board.decks[0], "graphic", +(n === 8))
                          : issue("phones", {
                              op: "graphic",
                              enabled: n === 8,
                            })
                      }
                    >
                      {n} bands
                    </button>
                  ))}
                </div>
              </div>
              {eq.graphic ? (
                <Graphic
                  key={tab}
                  points={eq.points ?? basePoints}
                  disabled={disabled}
                  set={(i, point) => {
                    const d = board.decks[0];
                    if (master)
                      void issue(
                        "control",
                        {
                          change: {
                            op: "equalizer",
                            side: 0,
                            id: d.id,
                            rev: d.rev,
                            value: i,
                            point,
                          },
                        },
                        "master-point-" + i,
                      );
                    else
                      void issue(
                        "phones",
                        { op: "equalizer", band: i, point },
                        "phone-point-" + i,
                      );
                  }}
                />
              ) : (
                bands.map((band, i) => (
                  <Strip
                    key={band}
                    id={tab + "-" + band}
                    label={["Lows", "Mids", "Highs"][i]}
                    v={eq[band]}
                    min={-12}
                    max={12}
                    home={0}
                    set={master ? send("master_" + band) : (v) => local(i, v)}
                  />
                ))
              )}
            </fieldset>
            {master && m && <AutoGain s={s} m={m} disabled={disabled} />}
            {!master && (
              <div className="outputReset">
                <button
                  data-id="bus-reset"
                  disabled={disabled}
                  onClick={() => issue("phones", { op: "reset_eq" })}
                >
                  <Icon name="reset" size={13} />
                  Reset EQ
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
