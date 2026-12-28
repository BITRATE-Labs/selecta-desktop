import { Component, type ReactNode } from "react";
import { send } from "./api";

type Props = { page: string; children: ReactNode };

/** Leave the toolbar, deck controls and running program mounted if the
 * editor cannot draw a layer. Normal tab changes keep previews warm. */
export class VisualRecovery extends Component<Props> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    void send("log", {
      action: "ui",
      text: "Visuals: " + String(error?.stack ?? error),
    }).catch(() => {});
  }

  componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.page !== this.props.page)
      this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="vjWarning">
        Selecta couldn’t show this view. You can try again or return to the
        decks.
        <button type="button" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
      </div>
    );
  }
}
