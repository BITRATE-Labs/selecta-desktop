import type { Room } from "./desk-snapshot";
import type { FriendClient } from "./friend-vault";
import { publicCode } from "./room-link.ts";

type Request = NonNullable<FriendClient["room"]>;
type Listing = { code: string; title: string; djs: number; listeners: number };
export type FriendRoom = Listing & { displayName: string };
type Visit = {
  invite: string;
  role: string;
  request: Request;
  card: string;
  next: number;
  offered: boolean;
  pending: boolean;
  listed?: string;
};
type State = {
  request?: Request;
  edit: boolean;
  title?: string;
  shown: boolean;
  failed: boolean;
  accepting: boolean;
};

function makeCard() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// Every account and visit gets a different, short-lived handle. Authentication
// stays on the account connection. Neither DJ invites nor rosters go to it.
export class RoomContacts {
  private visit?: Visit;
  private state: State = {
    edit: false,
    shown: false,
    failed: false,
    accepting: true,
  };
  private readonly watchers = new Set<() => void>();
  private readonly manage: (change: object) => Promise<boolean | void>;
  private readonly now: () => number;
  constructor(
    manage: (change: object) => Promise<boolean | void>,
    now = () => Date.now(),
  ) {
    this.manage = manage;
    this.now = now;
  }
  get = () => this.state;
  subscribe = (f: () => void) => {
    this.watchers.add(f);
    return () => {
      this.watchers.delete(f);
    };
  };
  private patch(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    for (const f of this.watchers) f();
  }
  connect(request?: Request, edit = false) {
    if (request === this.state.request && edit === this.state.edit) return;
    this.end(true);
    this.patch({ request, edit, accepting: true });
  }
  private end(clear = false) {
    const v = this.visit;
    if (v) {
      this.visit = undefined;
      if (clear && v.offered)
        void this.manage({ action: "contact", card: null });
      if (!v.pending) this.withdraw(v);
    }
    if (this.state.title || this.state.failed || this.state.shown)
      this.patch({ title: undefined, failed: false, shown: false });
  }
  private withdraw(v: Visit) {
    void v.request("update", { card: v.card, close: true }).catch(() => {
      /* expires automatically */
    });
  }
  allow(accepting: boolean) {
    if (accepting === this.state.accepting) return;
    // Retire even an already disclosed handle. Friend discovery can
    // continue with a new handle that never enters the room.
    if (!accepting) {
      const title = this.state.title;
      this.end(true);
      if (title) this.patch({ title });
    } else if (this.visit) this.visit.next = 0;
    this.patch({ accepting });
  }
  async discover(title?: string, active = false) {
    if (title && !this.state.edit) return;
    const name = title?.trim().slice(0, 40) || undefined;
    this.patch({ title: name, failed: false, shown: false });
    if (this.visit) this.visit.next = 0;
    if (
      name &&
      !active &&
      !(await this.manage({ action: "listener_code", name })) &&
      this.state.title === name
    ) {
      this.patch({ title: undefined, failed: true });
    }
  }
  // Called from room snapshots, including while every panel is closed.
  follow(r: Room | undefined, listeners: number) {
    const { request, edit, accepting } = this.state;
    const g = r?.group,
      settings = g?.settings;
    if (
      !request ||
      !edit ||
      !r?.online ||
      !g ||
      g.ended ||
      !settings?.friend_cards
    ) {
      if (this.visit || this.state.title) this.end();
      return;
    }
    const self = g.people.find((p) => p.role === r.role);
    if (!self?.live || !self.connected || self.access === "listener") {
      this.end();
      return;
    }
    if (
      this.visit &&
      (this.visit.invite !== r.invite || this.visit.role !== r.role)
    )
      this.end();
    if (
      this.state.title &&
      (self.access !== "owner" || settings.listing !== null)
    ) {
      void this.discover();
    }
    const title = this.state.title;
    if (!accepting && !title) {
      this.end();
      return;
    }
    const code =
      title &&
      settings.listed === "Listener code active" &&
      r.public_id &&
      publicCode(r.public_id);
    const v = (this.visit ??= {
      invite: r.invite,
      role: r.role,
      request,
      card: makeCard(),
      next: 0,
      offered: false,
      pending: false,
    });
    const current = this.now();
    // Publish immediately on visibility changes. Count changes wait for
    // the next heartbeat so a busy room doesn't generate a request per join.
    if (v.pending || (current < v.next && v.listed === (code || undefined)))
      return;
    const listing: Listing | null =
      code && title
        ? {
            title,
            code,
            listeners,
            djs: g.people.filter(
              (p) => p.access !== "listener" && p.live && p.connected,
            ).length,
          }
        : null;
    v.next = current + 30000;
    v.listed = listing?.code;
    v.pending = true;
    void this.send(v, listing);
  }
  private async send(v: Visit, listing: Listing | null) {
    try {
      await v.request("update", { card: v.card, listing });
      if (this.visit !== v) return;
      const shown = !!listing && this.state.title === listing.title;
      if (this.state.failed || this.state.shown !== shown)
        this.patch({ shown, failed: false });
      if (!v.offered && this.state.accepting) {
        v.offered = true;
        if (!(await this.manage({ action: "contact", card: v.card })))
          v.offered = false;
      }
    } catch {
      if (this.visit === v && !this.state.failed)
        this.patch({ failed: true, shown: false });
    } finally {
      v.pending = false;
      if (this.visit !== v) this.withdraw(v);
    }
  }
}
