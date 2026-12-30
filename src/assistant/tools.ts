import { Directory } from "./library";
import { recentLoads } from "../history-store";
import type { Session } from "./rehearsals";
import { collection, deskSummary, taste, type State, type Desk } from "./desk";
import { markerTools } from "./markers";
import { editList, editMetadata } from "./edits";
import { settingTools } from "./settings";
import { autoMix, control, drops, load, mix } from "./play";
import { account, type Account, type useAssistantSession } from "./session";
import type { Approval, Host } from "./turn";
import type { Permission } from "./permissions";
import { Guidance, type Args } from "./input";
import { peopleTools } from "./people";
import { vaultTools } from "./vault";
import { sharingTools } from "./sharing";
import { cloudLists } from "./cloud-lists";

export type Owner = NonNullable<ReturnType<typeof useAssistantSession>>;

// Reading a linked library involves making a private copy. Reuse just the
// ordered IDs until its edition or sign-in changes. Resolve current privacy
// and availability against the live directory every time we draft a set.
const linked = new WeakMap<
  Owner,
  { epoch: number; pending: Promise<Session[]> }
>();
function sourceLoads(owner: Owner, user: Account, epoch?: number) {
  if (epoch == null) return;
  const last = linked.get(owner);
  if (last?.epoch === epoch) return last.pending;
  const pending = user
    .ask<Session[]>("assistant_history", { epoch })
    .catch(() => {
      if (linked.get(owner)?.epoch === epoch) linked.delete(owner);
      return [];
    });
  linked.set(owner, { epoch, pending });
  return pending;
}
export function connect(
  owner: Owner,
  read: () => State,
  signal: AbortSignal,
  progress: Host["progress"],
  propose: Approval,
  record: (action: string) => void,
  links: string[] = [],
  permission: Permission = "ask",
): Host {
  const user = account(owner, signal);
  let recent: ReturnType<typeof recentLoads> | undefined;
  const dir = new Directory(() => collection(read().lib));
  const desk: Desk = { dir, read, account: user, signal, record };
  const markers = markerTools(desk),
    settings = settingTools(desk);
  const people = peopleTools(desk, links),
    vault = vaultTools(desk);
  const share = sharingTools(desk, people, vault),
    playlists = cloudLists(desk, people);
  function accountCommand(tool: string, a: Args, approve: Approval) {
    switch (tool) {
      case "people":
        return people.list(a);
      case "friend":
        return people.manage(a, approve);
      case "friend_access":
        return people.access(a, approve);
      case "vault":
        return vault.list(a);
      case "transfer":
        return vault.transfer(a, approve);
      case "share_track":
        return share(a, approve);
      case "cloud_playlists":
        return playlists(a, approve);
      default:
        throw new Guidance("Choose a listed tool.");
    }
  }
  return {
    dir,
    signal,
    step: user.step,
    progress,
    permission,
    propose: async (choice, automatic) => {
      user.valid();
      if (!automatic) await propose(choice);
      user.valid();
      if (!(await user.access()))
        throw new Guidance("Access changed. Sign in to Selecta again.");
    },
    taste: () => taste(read()),
    setTaste: async () => {
      user.valid();
      const epoch = read().lib.native?.epoch;
      recent ??= recentLoads().catch(() => []);
      const [local, other] = await Promise.all([
        recent,
        sourceLoads(owner, user, epoch),
      ]);
      user.valid();
      const state = read();
      const sessions =
        epoch === state.lib.native?.epoch && Array.isArray(other)
          ? [...local, ...other]
          : local;
      return { ...taste(state), sessions };
    },
    desk: () => deskSummary(desk),
    position: (id) =>
      read().s.view.board.decks.find((d) => d.id === id && d.playing)?.pos ?? 0,
    perform: (tool, a, approve, heard) => {
      user.valid();
      if (
        ["inspect", "listen", "verify_markers", "set_drop", "marker"].includes(
          tool,
        )
      )
        return markers(tool, a, approve, heard);
      switch (tool) {
        case "playlist":
        case "queue":
          return editList(desk, a, approve, tool === "queue");
        case "metadata":
          return editMetadata(desk, a, approve);
        case "settings":
        case "setting":
          return settings(tool === "setting", a, approve);
        case "control":
          return control(desk, a, approve);
        case "drops":
          return drops(desk, a, approve);
        case "load":
          return load(desk, a, approve);
        case "align":
        case "bass_swap":
          return mix(desk, a, approve, tool === "bass_swap");
        case "auto_mix":
          return autoMix(desk, a, approve);
        default:
          return accountCommand(tool, a, approve);
      }
    },
  };
}
