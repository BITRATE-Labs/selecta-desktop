# VRDex integration and a front page for live sets

Status: proposal, 24 December. Nothing is built.

1. Selecta's VRDex panel today is three lookup forms. It never links an account, never ties a room to an event, and its only write is opening a sandbox web page.
2. Redesign it around the DJ's night: pick your profile once, see your events, attach the room to your set, go live, then publish the recording. Stage 1 ships the new panel on the public reads that already exist. It is only worth releasing once those reads come from production VRDex, not the sandbox.
3. A set's row on its VRDex event page is the first front door: **Listen in Selecta** beside the DJ who is playing. selecta.basicbit.net stays the room directory and gains event cards drawn from VRDex's public API. VRDex Home's **Live now** row comes last, because it is off in production and gated on an open question.
4. VRDex owns events, sets, credits, artwork and the verified room attachment. The relay owns liveness, the listener key and the listener count. The reader joins the two; the relay never calls VRDex.
5. Streaming without OBS can be done in two ways. Either Selecta sends its own stream (the native broadcasting spec), or VRDex's restream worker joins the room and streams it (V4). Broadcast controls inside Selecta need a new VRDex control API and a security decision (V5, S7).

Terms. **Room**: a Selecta B2B session relayed through `selecta-rooms.basicbit.net`. **Listing**: a room's entry in the relay's public directory. **Set**: one timed slot in a VRDex event lineup, with a stable ID. **Program**: the single continuous stream an event sends to a world. **Managed broadcast**: VRDex's restream worker composing that program. **VRCDN**: the streaming service VRChat clubs use; it gives one PC URL (`rtspt://`) and one Quest URL (`https://….live.ts`) per stream. **On air**: VRDex's observation, under 15 seconds old, of which set a managed broadcast is carrying.

Sources. "Read" means the file or page was read on 24 December. "Inferred" means concluded and not checked. VRDex facts come from `origin/main` at `91b768381` (17 December). Nobody called vrdex.net, sandbox.vrdex.net or the relay. Whether production VRDex runs `origin/main` is not known.

## What exists today

### Selecta (read)

| What | Where |
| --- | --- |
| Three entry points to one modal: Session menu (**VRDex events and profile…**), Settings and the profile menu (both **VRDex profile…**). All three open the Event lineup tab | `src/main.tsx:1955`, `src/settings.tsx:471`, `src/caption.tsx:358`, `src/main.tsx:2049`, rendered at `src/main.tsx:3025` |
| Modal with tabs **Event lineup**, **My sets**, **Room profile**; default tab is the event paste box | `src/vrdex.tsx:281-558`, default at `:282`, tabs at `:388-416` |
| Event lookup, lineup list, **Copy link** for VRCDN player links, 1-second availability timer | `src/vrdex.tsx:116-279` |
| Profile lookup by pasted link, **Use in rooms**, pictures checkbox | `src/vrdex.tsx:478-538` |
| My sets: a handle field prefilled from the saved profile, **Find sets**, **View sets**, **Review on VRDex** (opens a browser). Nothing is sent until **Find sets** is pressed; this is deliberate and documented | `src/vrdex-sets.tsx:62-302`, `docs/Connections.md:157` |
| Parsing and storage. The chosen profile is `{slug, id}` in `localStorage` | `src/vrdex-data.ts:237-279` |
| Native reads from `https://vrdex.net/api/v0/{people,events}/<slug>`, anonymous | `src-tauri/src/services/vrdex.rs:64-106` |
| Set reads from `https://sandbox.vrdex.net` only. Every set command re-reads the person first, so one lookup is two requests. On-air accepted only when under 15 s old and only for a set that credits the profile | `src-tauri/src/services/vrdex/sets.rs:6`, `:107-125`, `:158` |
| Browser allowlist has `sandbox.vrdex.net`, not `vrdex.net` | `src-tauri/src/https.rs:73` |
| Native OAuth helper: system browser, PKCE, one-use loopback callback on `127.0.0.1:41769`, used for Beatport and SoundCloud. Its authorize URL carries no `scope` or `resource` parameter | `src-tauri/src/oauth.rs:1-67` |
| The agent API refuses `vrdex`, `vrdex_sets` and every room change | `src-tauri/src/desk/agent.rs:1318-1322` |
| Listing form: **Room name**, **List publicly**, relay answer. Only the owner lists | `src/audience.tsx:149-228`, `src/startup-room.tsx:109-166`, `src/welcome.tsx:56-65` |
| A listing reaches the leader's clock as `Manage::Listing { name }` and is shared with every member as `Settings.listing` | `room/src/stage/roles.rs:56`, `:88`, `room/src/stage/clock/members.rs:311`, `room/src/stage/clock.rs:610` |
| Relay listing fields: `name` (40), `dj` (28), `listeners`, `app`, `network`, `key`, `requests`. Unknown fields are dropped | `Rooms/worker.mjs:201-219` |
| Directory: `GET /v1/rooms`, `GET /v1/rooms/<CODE>`, 30 s expiry, 100 rooms, sorted by listeners, rate limited per caller address | `Rooms/worker.mjs:115-142`, `:435-461` |
| Browser origins allowed by the relay: the Selecta site and localhost. Requests with no `Origin` (servers, desktop) pass | `Rooms/worker.mjs:63-71`, `:86-89` |
| Desktop sends the listing every 10 s as `announce {json}` or `unlisted {json}` | `room/src/stage/edge.rs:289-310`, `:464-467` |
| Web front page: a code field and a text list (**name · dj · N listening**, **Decks**, **Radio link**, **Listen**). **Decks** is `/#<CODE>`; **Radio link** is `/#listen=<CODE>` | `web/src/main.tsx:138-213`, `src/room-link.ts:17-21`, `:59-65` |
| Site CSP: images from self and `data:` only, `frame-ancestors 'none'` | `web/vite.config.ts:32`, `:110` |
| A room holds 8 listeners. Each costs the leader about 3.1 Mbit/s of upload per playing deck | `docs/Rooms.md:92`, `:150`, `:178` |
| A listing makes listener traffic readable by anyone, the relay included | `docs/Rooms.md:94` |
| A tracklist for VRDex is made in **Recordings → Tracklist** and pasted on the site | `docs/Connections.md:161` |
| Stage draws visuals as a local web page; OBS captures it as a Browser Source and streams | `docs/Stage.md:1-30` |
| No encoder, RTMP or HLS code in the app. "Rebroadcast" appears nowhere in Selecta | grep over `src`, `src-tauri`, `room`, `engine`, `web` |
| Tests: `Tests/vrdex.mjs` (parsers only), `src/services-test.ts`, `Tests/services.py` (writes the `gigs.json` and `sets.json` lab fixtures; a lab folder holds one `sets.json` for every event), `Tests/room-directory.mjs`, `web/check-relay.mjs` | file list, `Tests/services.py:29-40` |

### VRDex (read from `origin/main`)

| What | Where |
| --- | --- |
| Public reads: events, people, `people/:slug/events`, worlds, `events/:slug/sets`, `events/:slug/sets/:setId`. All `/api/v0` routes allow cross-origin browser clients | `docs/developers/public-api.md:107-141`, `:368-390` |
| Anonymous public reads: 120 a minute per address. Authenticated: 600 | `docs/developers/api-rate-limits.md:131-135` |
| `onAir.setId` with `observedAt`/`expiresAt`; clear it at expiry or on any failed read. It exists only while a managed broadcast session has fresh evidence of the encoded set and its public output. An event with no managed broadcast never has it | `docs/developers/public-api.md:384-387`, `convex/_eventSets.ts:171-198` |
| Recording link and tracklist per credited artist per set. "Only the website authorizes a save." The plan says to check that DJs can finish unaided "before considering desktop authorization" | `convex/eventSets.ts`, `docs/planning/dj-sets.md` |
| OAuth: Authorization Code with PKCE, public clients without secrets, refresh rotation, self-serve app registration at `/developers/apps`. The docs say loopback redirects are "for local development"; the validator accepts `http://` loopback redirects for any app and ignores the port when matching at authorize | `docs/developers/oauth-apps.md`, `packages/api-contracts/src/oauth-url.ts:24-30`, `packages/api-contracts/src/oauth.ts:245-258`, `convex/_oauth.ts:185-200` |
| `GET /api/v0/me/profiles` lists owned profiles (`profile:read`). `GET /api/v0/me/events` lists events of communities the caller owns (`events:read`); it is not a list of sets the caller is credited on | `docs/api/openapi.yaml:3540`, `:3622` |
| Home **Live now**: event-led row built from stream probes (VRCDN, Twitch), one retained player, refresh every minute, observations live 90 s, off unless `EVENT_LIVE_ENABLED=true`. Enabling needs the VRCDN viewer-accounting question accepted (issue 217): a probe may use a viewer slot | `apps/web/src/app/_components/home-live-now.tsx`, `convex/eventLive.ts:22-36`, `docs/deployment/event-live-now.md` |
| Managed broadcast: one worker per event pulls each performer's input, composes one program, pushes to the organizer's output. Input kinds: `vrcdn`, `twitch`, `direct_media` | `convex/_broadcastInputUrl.ts:7-11`, `docs/deployment/restream-worker.md` |
| Worker profile: Fargate 4 vCPU, 8 GiB, one task per event session, 12-hour cap. Hosts use Start/Stop, automatic/manual, Next and Hold on the website | `docs/deployment/restream-worker.md` |
| The public API has no broadcast or media-control path | path list of `docs/api/openapi.yaml` |

So "our rebroadcasting capability" is VRDex's restream worker. Selecta has none.

### External facts

- Read (creators.vrchat.com, Video Players): the Unity player does not play live streams; AVPro does. One new URL per user every 5 seconds across all players.
- Read (creators.vrchat.com, allowlist page): `*.vrcdn.live`, `*.vrcdn.video`, `*.vrcdn.cloud`, `*.topaz.chat`, `*.twitch.tv` and `*.youtube.com` are allowlisted. Other hosts play only for viewers who enabled **Allow Untrusted URLs**, and in Public and Group Public instances only if the world's creator also added the host to the world's own list.
- Read (this repo, `src/vrdex-data.ts:113-118`): VRCDN playback URLs are `rtspt://stream.vrcdn.live/live/<id>` and `https://stream.vrcdn.live/live/<id>.live.ts`.
- From the native broadcasting spec (`2026-12-24-native-broadcasting.md`, "Facts researched"; not re-read here): VRCDN ingest is plain RTMP at `rtmp://ingest.vrcdn.live/live`.
- Not verified: what a VRCDN account costs. vrcdn.live shows no prices and points to a Patreon.

## Critique of the current panel

1. **Organized by API, not by task.** The tabs are the three endpoints. A DJ's task is "I play at 9, set me up". Nothing answers it.
2. **Every door opens the wrong room.** Two of the three entry points say **VRDex profile…** and land on the event paste box, because the modal always opens on Event lineup (`vrdex.tsx:282`).
3. **The default tab serves someone else.** Event lineup copies PC and Quest player links (`vrdex.tsx:221-241`). That is a host's job. The DJ has to fetch a URL from a browser although their own events are one public read away.
4. **Identity is entered in two shapes and proven never.** Room profile takes a `vrdex.net/…` link ("Links are unverified", `vrdex.tsx:509`). My sets prefills the handle but strips only a `sandbox.vrdex.net/` prefix (`vrdex-sets.tsx:79-83`), so pasting the same `vrdex.net/…` link there just leaves the button disabled, with no message. The choice lives in `localStorage`, so it does not exist on a second computer.
5. **My sets takes three clicks to reach a browser tab.** Find sets, View sets, Review on VRDex. Picking a set changes nothing in Selecta: not the room, the listing or the recording.
6. **"On air" is nearly invisible.** It shows only after a manual Refresh and turns itself off within 15 seconds with no re-read (`vrdex-sets.tsx:41-60`).
7. **The environment leaks.** The label reads "Public DJ handle · VRDex sandbox". Profiles come from production and sets from the sandbox, so one handle can resolve to two different people, and a real DJ's real sets are not on the sandbox at all.
8. **Reassurance outweighs function.** "This won't start a broadcast", "Nothing is published here", "Your audio and tracklist stay on this computer". Each is true and each restates a promise in `docs/Connections.md`; together they are most of the words on a panel that does very little.
9. **Errors pass straight through.** `vrdex-sets.tsx:136` shows the first 180 characters of whatever the backend returned. The Rust side writes most of them as sentences, but a TLS or parse failure arrives raw.
10. **Missing states.** My sets has no retry button and no loading state beyond one line; the event tab has no list of anything, only a paste box.

Keep: the strict parsing in `vrdex-data.ts`, pinning event, set and artist IDs before opening a browser (`sets.rs:131-149`), the 15-second freshness rule, pictures off by default.

## Design

### D1. One panel, ordered as the night

Replace the three tabs with one view that changes with state. Menu entry becomes **VRDex…** in all three places.

**No profile**

> **VRDex**
> Choose your profile to see your sets and show your name in rooms.
> [vrdex.net/your-name] [Find] · Look up an event

After S6 the field is replaced by [Link VRDex] and "Finish in your browser." [Cancel]; several owned profiles ask "Which profile do you play as?".

**Profile chosen** (header, then the list)

> (picture) **Oxide Cloud** · vrdex.net/oxide-cloud · [⋯]
> **Your events**
> Fri 9:00 PM · Club Name · Event title · [Tonight]
> Sat 11:00 PM · Other Club · Event title

The `⋯` menu holds **Show profile pictures**, **Share my profile in rooms**, **Look up an event**, **Remove profile**. The list is `people/:slug/events`: one read, next 5 events, event start times. An event is **Tonight** when it starts within 12 hours; only a Tonight event's sets are read without being asked. That keeps opening the panel to three requests.

This reverses a documented behaviour. Today nothing is sent until the DJ presses **Find sets** (`vrdex-sets.tsx:62`, `docs/Connections.md:157`). After S1 the panel reads VRDex when it opens, but only for a profile the DJ chose earlier, and it polls on-air only for a set they attached. `docs/Connections.md` and `docs/Privacy.md` change in the same stage to say so.

**An event, opened**

> **Event title** · Club Name
> Your set: Fri 9:00 – 10:00 PM, local time
> Before you: DJ A · After you: DJ B
> [Use for this room]

**Attached** (panel and a chip in the room caption: "Event title · 9:00 PM")

> Room · Listed · 5 listening
> VRDex · On air
> [Detach] · Open event page

Each line is a separate fact from a separate source and stays separate: the relay's answer and what VRDex observes. S5 adds a third, **Stream**, for what this computer sends. The VRDex line reads **On air** while a fresh observation names this set, **Not seen on air** otherwise, and **Can't tell right now** after a failed read. "Not seen" is deliberate: an event without a managed broadcast never reports on air, so the app must not claim the DJ is off air.

Polling: one read of `events/:slug/sets` (a new `air` operation that does not re-read the person), only while the panel or chip is visible, from 10 minutes before the set to its end. Re-read 3 seconds before `expiresAt`, never sooner than 5 seconds or later than 10 seconds after the last read. A fixed 10-second timer against a 15-second observation would blink. That is at most 12 reads a minute against a limit of 120 per address; on 429 wait a minute.

**After the set**: "Set finished. Add your recording and tracklist on VRDex." [Open set page] · Make a tracklist (opens **Recordings**)

| State | Copy |
| --- | --- |
| Loading | Loading your events… |
| No events | No upcoming events credit this profile. |
| Event has no set for you | This lineup has no timed set for you yet. |
| Read failed | Couldn't load your events. [Try again] |
| Rate limited | VRDex is busy. Try again in a minute. |
| Profile not found | No public DJ profile at that link. |
| Handle now points elsewhere | That link now belongs to a different profile. Choose your profile again. |
| Lineup changed since chosen | The lineup changed. Pick your set again. |
| Attach while not owner | Only the room owner can attach an event. |
| Linking cancelled (S6) | Linking was cancelled. |
| Account has no profile (S6) | This account has no DJ profile. Create one on VRDex, then link again. |
| Offline test profile | This test profile is offline. |

The mapping from state to copy is one pure function in `src/vrdex-data.ts`, so `Tests/vrdex.mjs` can cover every row without a window.

Recommendation: this single flow. Rejected: polishing the three tabs (keeps the wrong order); a wizard (the DJ returns to this panel mid-set, so it must be a status view, not a sequence).

### D2. Identity: a pasted link now, OAuth only when something needs authority

The pasted public link stays until a feature needs proof of who the DJ is. Two do: one-click attach from the desktop (V2b) and broadcast controls (V5). Linking is built with the first of those, not before. On its own, OAuth saves one paste per computer and adds a refresh token on disk.

When built (S6): add `Provider::Vrdex` to `src-tauri/src/oauth.rs` (authorize `https://vrdex.net/oauth/authorize`, redirect `http://127.0.0.1:41769/vrdex`, scope `profile:read` only). `events:read` is not requested: it lists events of communities the caller owns, which the DJ flow never uses. The shared helper sends no `scope` today, and VRDex counts a token as API traffic only when it was "issued for the API resource" (`public-api.md:143`), so `Attempt::url` gains `scope` and, if VRDex requires it, `resource` (inferred; check against the authorize handler). Read `/api/v0/me/profiles`, store `{slug, id}` as today, keep the refresh token the way Beatport's is kept. Then remove the pasted-profile path: one way to say who you are, and it is verified. Public reads stay anonymous either way.

No VRDex code change is needed for the redirect: the validator already accepts loopback HTTP for any app. The docs only describe it as a development allowance, so shipping a production client on it is a policy call, not a patch.

Rejected: keeping both forever (two identities, one unverified); a device-code flow (VRDex has none); a personal API token pasted into Selecta (a secret in a text box).

### D3. Attaching a set to a room

**Use for this room** does three local things: sets the room name to the event title (trimmed to 40 characters), adds an event reference to the listing, and remembers the set for the after-set link. It does not list the room; **List publicly** stays its own checkbox, off by default.

The reference travels with the listing as one new optional field:

```json
"event": { "community": "our-club", "slug": "first-night", "setId": "k57…" }
```

`community`, `slug`: VRDex slugs (3-64, `a-z0-9-`). `setId`: `[A-Za-z0-9_-]{1,128}`. Nothing else. The room name already carries the title, and a reader that wants artwork or a lineup gets it from VRDex with these three values. The relay validates and stores it; an older relay drops it (`worker.mjs:217`).

This is also a room-protocol change, not only a relay change. The listing goes from the owner to the leader's clock as `Manage::Listing { name }` and back to every member inside `Settings`. Both gain an optional `event`. Before sizing S2, check that a 0.7.12 member still parses a roster and a manage message carrying the new field (read: neither type uses `deny_unknown_fields`; inferred from `room/Cargo.toml`: the wire is `serde_json`, which ignores unknown fields; no mixed-version test was run). If it does not, S2 needs a room network version bump.

Only the owner attaches, as with listing. Rejected: letting any DJ attach (a guest could relabel someone's room); attaching from a computer that is not the owner (pass ownership first; the panel says so).

**Making the attachment verified.** A listing's `event` is a claim by whoever owns the room. VRDex believes it only when the owner of a profile credited on that set confirms it on the VRDex website, the same authority that publishes a recording link today. In Selecta, once the room is listed, the attached panel shows [Add to VRDex]: it runs the existing pinned checks (`sets.rs:131-149`) and opens the set's page with the room code in the address. VRDex shows "Attach room ABC123 to this set?" [Attach] to a signed-in credited owner. No desktop token, no new scope.

Rejected for the first version: a `PUT …/sets/:setId/room` called by the desktop with a new `sets:write` scope (V2b). It is one click instead of two, but it puts a write-capable refresh token on every DJ's disk and skips the gate VRDex's own plan sets ("Only the website authorizes a save"; rehearse "before considering desktop authorization"). Build it if DJs skip the website step.

### D4. Where the front page lives

Three surfaces, in the order they can be reached.

1. **The set's row on its VRDex event page.** While the attached room is live, the row shows **Listen in Selecta** and the listener count. This is "a set we know is occurring at an event" in its most literal form, it needs only V2, and it does not depend on Live now.
2. **selecta.basicbit.net**, the room directory, including rooms attached to nothing. A listed room with an event reference becomes a card: the page reads `vrdex.net/api/v0/events/:slug/sets` from the visitor's browser (VRDex allows cross-origin reads), and if that set's verified `room.id` equals the listing's room it draws the event artwork, title, club, who is playing and the lineup neighbours. If not, it stays a plain row with **Event page** as a link. Unverified rooms never wear an event's artwork.
3. **VRDex Home, Live now.** A room becomes one more thing a live card can show. This is the largest audience and the last to arrive: Live now is off in production, built around stream probes, and waits on issue 217.

A card on any of them shows: event artwork (or the DJ's picture, or initials), event title, club, who is playing, listener count, and one primary action.

| Surface | Primary action | Secondary |
| --- | --- | --- |
| VRDex, set has a stream | **Play** (the stream, in VRDex's retained player) | **Listen in Selecta** → `selecta.basicbit.net/#listen=<CODE>`, new tab, "5 of 8 seats" |
| VRDex, room only | **Listen in Selecta** | Event page |
| Selecta site | **Listen** (joins the room in the page, as today) | Event page on VRDex; **Decks**; **Radio link** |

Be honest about seats. A room holds 8 listeners and each costs the DJ's upload. A front page that sends a crowd into a room fills it in seconds. The stream is the thing that scales; the room is the close-up. A full room shows "Room is full" and, when a stream exists, "Listen on VRDex".

Rejected: embedding the Selecta listener in VRDex (the site sends `frame-ancestors 'none'`, an iframe dies on navigation, and it spends seats); porting the wasm listener into VRDex (two homes for one protocol); a new standalone site (a third list to keep true).

### D5. Data contract

| Fact | Source of truth | Readers |
| --- | --- | --- |
| Event, schedule, world, artwork, lineup, set IDs, credits | VRDex | Selecta desktop and Selecta site (public API) |
| Who may speak for a set | VRDex: the owner of a profile credited on it, or event staff | VRDex only |
| Set ↔ room attachment, verified | VRDex, confirmed on the website by that owner (V2) | Public `sets[].room = { id, code }` |
| Set ↔ room attachment, as claimed | Relay listing `event` field, written by the room owner | Selecta site, as a link only |
| Room is live, listener count, listener key, room name, app version | Relay directory (30 s expiry) | Selecta site (browser), VRDex (server, once a minute) |
| What the program is carrying | VRDex `onAir`, managed broadcasts only | Selecta panel |
| Track titles, deck state, audio | The room, to its members only | Never on a front page in this spec |

Rules:

1. VRDex never stores the listener key. It stores the 64-hex room ID and derives the 6-character code. Liveness and the key come from the relay at read time.
2. Only listed rooms are attached on VRDex. A listed room's ID is already public in `/v1/rooms`; a private room's is not, and VRDex's public API must not become the place it leaks. VRDex resolves the code against `GET /v1/rooms/<CODE>` when the owner confirms and refuses a room the relay does not list. Selecta shows [Add to VRDex] only while listed.
3. VRDex shows a room only when its own attachment record matches a live relay entry. A claim in a listing is never enough for VRDex.
4. VRDex reads `GET /v1/rooms` from its server during the existing one-minute refresh: one request for all rooms, no `Origin` header, so no relay configuration changes. Browsers on vrdex.net never call the relay.
5. The relay never calls VRDex. The Selecta site does the comparison in the browser (D4). Visitors' browsers therefore contact vrdex.net; `docs/Privacy.md` and the site CSP (`connect-src`, `img-src https://vrdex.net`) say so.
6. Detach, unlist, room close or 30 seconds of silence removes the card from the Selecta site. VRDex follows within about 90 seconds, the life of its observations. Nothing is kept as history; the VRDex row is deleted when the event ends.

Rejected: relay as source of truth for attachment (it has no idea who a DJ is); the relay verifying listings against VRDex and stamping `verified` (a second VRDex client, a cache and a failure mode, for a check the reader can do itself); VRDex as source of liveness by having Selecta post heartbeats to VRDex (a second heartbeat for a fact the relay already has).

### D6. Sending visuals and audio without OBS

What a world needs: a URL an AVPro video player can open. Today the chain is Stage page + master audio → OBS → RTMP → VRCDN → `rtspt://…` for PC and `https://….live.ts` for Quest. OBS does three jobs: capture, encode, send.

Two designs are possible. This spec describes both and does not choose.

**Reading A: Selecta sends its own stream.** The native broadcasting spec owns the encoder, capture of the Stage frame, bitrate, the stream key and the **Go live** button. Its stage 1 (Go live and a readout driving the OBS that is already connected) is small; its built-in encoder is size L and waits on a two-day spike. VRDex needs no media change: a DJ's VRCDN stream is already a set's input (`vrcdn` in `_broadcastInputUrl.ts`). With a managed broadcast the worker pulls it into the program; without one it is the player link itself.

- For it: visuals include Stage clips from the DJ's disk; no VRDex work; no room seat used.
- Against: every DJ needs their own VRCDN account and stream key; built-in audio tops out at 192 kbit/s AAC; someone must press Go live on the computer that sends. When the room is hosted on an unattended computer, nobody is there to press it. In an event without a managed broadcast this reading does not use VRDex's restream worker at all.

**Reading B: VRDex's worker pulls the set out of the room (V4).** A fourth input kind, `selecta_room`. The worker runs a native build of the room listener (`room/src/stage/listen.rs`), joins with a listener code, and gets the same 48 kHz mix every member hears. Video is a slate with the event artwork first; a headless render of Stage from the room's deck state later.

- For it: nothing to install, configure or press on any DJ's computer; no per-DJ VRCDN account; works from a browser deck; a B2B hands over inside one room with no source switch; audio reaches the worker uncompressed and is encoded once.
- Against: a Rust binary in VRDex's worker image; one of 8 seats and about 3.1 Mbit/s of leader upload per playing deck; Stage clips live on the DJ's disk, so full visuals need more than deck state; it exists only for events that run a managed broadcast (a Fargate task per event session; recalled list price about $0.20 an hour, not checked). Size L.

A is cheaper to reach and carries full visuals. B is the only one that needs nothing from the DJ. If audio and a slate are enough for a first version, B is the better answer; if the Stage picture matters from day one, A is.

What this spec builds either way is small:

- **S5, a Stream line** in the attached panel: **Not sending**, **Live · 3.4 Mbit/s**, **Reconnecting**, **Stopped**, read from the broadcasting spec's readout (`obs_control` `stream`, its stage 1). It is a status and a link, [Stream…], that opens that spec's Stream block. There is one Go live button in the app and it lives there.
- No stream-ID check against VRDex. The broadcasting spec holds only the secret key, in Windows Credential Manager, and never returns it; the public stream name is not known to Selecta. VRDex's own on-air observation is the check.

Other options:

| Option | What it is | Why not |
| --- | --- | --- |
| HLS to a bucket | Selecta uploads HLS segments; VRDex pulls the `.m3u8` as `direct_media` | 6-20 s of delay, storage credentials in the app, a bucket bill |
| Push ingest at VRDex | The worker accepts RTMP, SRT or WHIP | New public ingest infrastructure; today's worker only pulls |
| Hand Selecta the event's output key | Selecta sends straight to the organizer's output | A stream key leaves VRDex's secret store, and one DJ can cut the program |

**Broadcast controls in Selecta (S7, V5).** VRDex has Start, Stop, automatic/manual, Next and Hold on the website and no API for them. The design:

> Program · Live · DJ A · [Next] [Hold]
> ⋯ Start broadcast · Stop broadcast

Shown only to event staff of the attached event, which Selecta learns from VRDex after linking (S6). **Stop broadcast** asks once. Every button is one authenticated call to a new VRDex control API; VRDex stays the only place that decides and audits. Until that exists the panel shows the program state read-only and **Open broadcast console** (the website). This is the one place in the spec where a desktop token can change something live for a whole venue, so it waits for an explicit yes. The agent API keeps refusing all of it.

## Staged plan

Each stage ships alone. VRDex stages are built in the VRDex repository. Desktop stages reach DJs only in a desktop release.

### Selecta

**S1. The panel, on today's reads. Size M.**
One view as in D1, using the saved profile and the existing `vrdex` and `vrdex_sets` commands plus one new `air` operation. Load events on open, read a Tonight event's sets, poll on-air as in D1. **Use for this room** sets the room name and remembers the set (in `localStorage` beside the profile; the settings spec moves that key later). No Stream line yet. Event lookup moves under `⋯`. Replace passed-through errors with the table in D1. Move the set host into one constant used by both Rust files.
Do not release S1 while that constant is `sandbox.vrdex.net`: real DJs' sets are not there, so the new panel would open on "No upcoming events" for everyone. When production has the set routes, change the constant and add `vrdex.net` to `https.rs:73`.
Files: `src/vrdex.tsx`, `src/vrdex-sets.tsx` (merge into one), `src/vrdex.css`, `src/vrdex-data.ts`, `src/caption.tsx`, `src/room-preferences.ts`, `src/main.tsx:1955`, `src/settings.tsx:471`, `src-tauri/src/services/vrdex.rs`, `src-tauri/src/services/vrdex/sets.rs`, `Tests/vrdex.mjs`, `Tests/services.py`, `src/services-test.ts`, `Scripts/desk-guide.html`, `docs/Connections.md`, `docs/Privacy.md`.
Verify: `Tests/vrdex.mjs` for every row of the state table through the pure function; Rust unit tests for `air` and the re-read schedule (fresh, 3 s left, expired, 429); `Tests/services.py` in a lab window for the open → event → attach path; a keyboard-only pass; screenshots at 1440 × 900.

**S2. Event reference in the listing, a link on the site. Size M.**
Add `event` to the listing (D3) end to end. The site shows **Event page** on rows that carry one.
Files: `room/src/stage/roles.rs:56`, `:88`, `room/src/stage/clock/members.rs:311`, `room/src/stage/clock.rs:610`, `room/src/stage/edge.rs:291`, `src/public-rooms.ts`, `src/audience.tsx`, `src/startup-room.tsx`, `Rooms/worker.mjs:201`, `web/src/relay.ts`, `web/src/main.tsx:138-213`, `docs/Rooms.md`, `web/PARITY.md`.
Verify: a 0.7.12 member in a room with a new leader (the check in D3) before anything else; `Tests/room-directory.mjs` (accepts a valid `event`, drops an invalid one, old relay ignores it); `web/check-room.mjs` and `web/check-relay.mjs` against a local `wrangler dev` relay. Ends at a relay deploy and a site deploy.

**S3. Add to VRDex. Size S. Needs V2.**
[Add to VRDex] in the attached panel while the room is listed (D3). Reuses the `review` operation's pinned checks and browser open, with the room code in the address.
Files: `src/vrdex.tsx`, `src-tauri/src/services/vrdex/sets.rs`, `docs/Connections.md`.
Verify: unit test that the link carries the code only for a listed room and refuses a changed lineup.

**S4. Event cards on the site. Size M. Needs V2.**
D4, surface 2. Files: `web/src/main.tsx`, a small `web/src/vrdex.ts`, `web/src/web.css`, `web/vite.config.ts:32-33` (`connect-src` and `img-src` gain `https://vrdex.net`), `docs/Privacy.md`.
Verify: with a stub VRDex, a matching room ID draws the card, a wrong one stays a plain row, a failed or slow read stays a plain row and never blocks **Listen**. Ends at a site deploy.

**S5. Stream line. Size S. Needs the broadcasting spec's stage 1.**
D6. Files: `src/vrdex.tsx`.
Verify: each of the four states renders from a fake readout.

**S6. Link with OAuth. Size M. Needs V1 and a yes to V2b or V5.**
D2. Files: `src-tauri/src/oauth.rs`, `src-tauri/src/services/vrdex.rs`, `src-tauri/src/protected.rs`, `src/vrdex.tsx`, `docs/Connections.md`, `docs/Privacy.md`.
Verify: unit tests for the callback parser with the `/vrdex` path and for the added `scope`; a lab fixture for `me/profiles` with zero, one and three profiles; one manual link against the sandbox.

**S7. Broadcast controls. Size M. Needs S6 and V5.**
D6. Files: `src/vrdex.tsx`, `src-tauri/src/services/vrdex.rs`.

### VRDex

**V2. A room on a set, confirmed on the website. Size M.**
Table `eventSetRooms { eventId, slotId, artistId, ownershipId, roomId, updatedAt }`, one row per set. The set row on the event page takes a room code from the address, checks it against the relay (D5 rule 2), and a credited owner confirms or removes it, with the same owner check as recordings. Project `room: { id, code }` into both set routes; the row shows **Listen in Selecta** and the relay's listener count while the room is live. Rows are deleted when the event ends. No new scope, no new write route.
Verify: backend tests for owner, non-owner, removed credit, replaced artist and an unlisted room; an event-sets flow test for the link.

**V3. Rooms in Live now. Size M. After V2, and only once Live now is on.**
In the minute refresh, read the relay's `/v1/rooms` once, match room IDs to `eventSetRooms`, and add `room: { code, listeners }` to `LiveEntry`. A set with a room and no stream needs a card with no player, which the row does not have today. Behind `EVENT_LIVE_ENABLED` and its own off switch.
Verify: fixture tests for relay down (cards without rooms stay), stale entry (room gone within 90 s), unattached room (never shown).

**V1. Register the "Selecta" OAuth app. No code. With S6.**
A public client, scope `profile:read`, redirect `http://127.0.0.1:41769/vrdex`. Verify: authorize, exchange and refresh from a script on the sandbox.

**V2b. Attach from the desktop. Size S. Only if the website step is skipped in practice.** `PUT` and `DELETE …/sets/:setId/room`, user authority, new scope `sets:write`.

**V4. `selecta_room` as a broadcast input. Size L. Reading B in D6.** Start with audio and a slate.

**V5. Broadcast control API for staff. Size M. With S7.**

Order: S1 now, released when the set host is production. S2 and V2 in parallel. Then S3 and S4. S5 when the broadcasting spec's stage 1 lands. V3 when Live now is on. S6, V1, S7, V5 and V4 wait for the answers below.

## Risks

- **Sandbox and production disagree.** Selecta reads profiles from production and sets from the sandbox. Until one host serves both, a DJ can see a profile whose sets do not exist. S1 keeps this behind one constant and is not released on the sandbox.
- **The panel now talks to VRDex on its own.** A documented "nothing is sent until you ask" becomes "reads when opened, for the profile you chose". Stated in D1 and in the docs.
- **False attachments.** A listing's `event` is the room owner's claim. Kept off VRDex entirely; on the Selecta site it is a link, never artwork, until VRDex's own record matches.
- **Room IDs.** VRDex stores and publishes a room ID only for a listed room (D5 rule 2).
- **Eight seats.** A front page multiplies listeners; the room cannot. D4 routes crowds to the stream. Raising the cap needs a fresh measurement (`docs/Rooms.md:183`) and costs the DJ upload.
- **Listing exposes the room.** Attaching does not list; listing stays a separate, informed choice (`docs/Rooms.md:94`).
- **Promoting open audio.** A listed room sends whole tracks, uncompressed, to anyone who clicks Listen. An event page and a home page pointing at it make it far more visible. Decide before S4 which rooms may be promoted.
- **Mixed versions in one room.** S2 changes two room messages. A room whose computers run different builds is exactly where that breaks if the check in D3 is skipped.
- **Live now may stay off.** `EVENT_LIVE_ENABLED` defaults to false and its probes may use VRCDN viewer slots (issue 217). V3 is invisible until it is on, which is why it is last.
- **VRChat allowlist.** Any stream host other than the allowlisted ones needs every viewer to enable Allow Untrusted URLs, and public instances need the world to allow the host too. This is why both readings in D6 end at VRCDN.
- **Tokens.** Nothing before S6 puts a VRDex token on disk. S6 adds a read-only one, stored like Beatport's, cleared by **Remove profile**. V2b and V5 would make it write-capable.
