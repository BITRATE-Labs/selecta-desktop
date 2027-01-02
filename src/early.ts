// What the window needs first is asked for before its code has loaded. The desk
// answers meanwhile. Each answer is used once.
import { invoke } from "@tauri-apps/api/core";

const answers = new Map<string, Promise<unknown>>();

export function askEarly() {
  for (const cmd of ["features", "settings", "library"]) {
    const answer = invoke("request", { req: { cmd } });
    // Whoever takes it hears of a failure.
    answer.catch(() => {});
    answers.set(cmd, answer);
  }
}
export function takeEarly<T>(cmd: string) {
  const answer = answers.get(cmd) as Promise<T> | undefined;
  answers.delete(cmd);
  return answer;
}
