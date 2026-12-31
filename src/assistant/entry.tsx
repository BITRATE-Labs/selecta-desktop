import { lazy, Suspense, useState } from "react";
import { openCloudPlaylists } from "../selecta-account";
import {
  useAssistantOffer,
  useAssistantSession,
  useAssistantSignIn,
} from "./session";
import type { State } from "./desk";

// No assistant window, tool bindings or network polling for ordinary logins.
const Panel = lazy(() => import("./panel"));
const Offer = lazy(() => import("./offer"));
const AskButton = lazy(() => import("./ask-button"));
export function Assistant({
  settings,
  ...state
}: State & { settings: () => void }) {
  const owner = useAssistantSession();
  const offer = useAssistantOffer();
  const signIn = useAssistantSignIn();
  // The panel takes over where the member allowed it.
  const [allowed, allow] = useState(false);
  if (!owner && !offer) {
    if (allowed) allow(false);
    if (!signIn) return null;
    return (
      <Suspense fallback={null}>
        <AskButton
          hint="Sign in to Selecta"
          onClick={() => openCloudPlaylists()}
        />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={null}>
      {owner ? (
        <Panel
          key={owner.member}
          owner={owner}
          state={state}
          settings={settings}
          reveal={allowed}
        />
      ) : (
        <Offer key={offer} allowed={() => allow(true)} />
      )}
    </Suspense>
  );
}
