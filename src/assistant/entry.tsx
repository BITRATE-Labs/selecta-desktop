import { lazy, Suspense } from "react";
import { useAssistantSession } from "./session";
import type { State } from "./desk";

// No assistant window, tool bindings or network polling for ordinary logins.
const Panel = lazy(() => import("./panel"));
export function Assistant(props: State) {
  const owner = useAssistantSession();
  if (!owner) return null;
  return (
    <Suspense fallback={null}>
      <Panel key={owner.member} owner={owner} state={props} />
    </Suspense>
  );
}
