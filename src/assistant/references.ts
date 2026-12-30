import { requireThat } from "./input";

// Keep service IDs, pagination cursors and contact proofs on this computer.
// Only records actually returned by this turn can be named by a later tool.
export class References<T> {
  private values = new Map<string, T>();
  private prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  show(value: T) {
    const ref = this.prefix + (this.values.size + 1);
    this.values.set(ref, value);
    return ref;
  }
  read(ref: unknown) {
    const value = typeof ref === "string" ? this.values.get(ref) : undefined;
    requireThat(value !== undefined, "Look up that item first.");
    return value;
  }
}
