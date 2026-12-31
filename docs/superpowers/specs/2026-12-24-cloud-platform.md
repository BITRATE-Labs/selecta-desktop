# Cloud platform: one account, one backend, the relay kept for rooms

Date: 2026-12-24. Status: proposal, nothing built. Scope: Convex, PostHog, cloud rooms, tracks and playlists in the cloud.

## Summary

1. A Selecta cloud already exists and is live: the website at trackselecta.com on one Convex project (production `upbeat-cormorant-912`). It already has members, friends, groups, shared playlists with history, an encrypted vault with per-file dedupe, audio sharing between members (groups and shared folders), scoped API keys and a browser-approved device login. Use it. Do not create a second Convex deployment.
2. The desktop has client code for it (playlist reading, group audio download, by pasted address and key) that is tested against offline fixtures only. It has never been verified against production. Stage 1 replaces the paste with the website's browser-approved sign-in, needs no server change, and is the first live test.
3. Keep the Cloudflare relay for everything that moves in real time inside a room. Move accounts, friends, saved rooms, playlists and sharing grants to Convex. Retire the separate Friends service before it is ever deployed.
4. A "cloud room" should be a saved room in Convex: a name, who may enter, and the code of whoever is leading it right now. A server-side always-on peer is possible (a pilot exists) but it must hold the room key, so it ends relay-blind encryption for that room. Not recommended now.
5. Sharing tracks between members is what the website was built for. Recommendation: ship what is built (your own vault, group audio) and keep it invite-only. Usage reporting is built, but release builds made in CI do not carry the PostHog token, so no build made there reports anything today.

## Terms

- **Deployment**: one Convex backend (database, functions, file storage) with its own URL. A Convex project has a production and a development deployment.
- **Relay**: the Cloudflare Worker `selecta-rooms`. It pairs sockets by room identifier and forwards encrypted packets. It never mixes audio.
- **Clock**: the process on the leader's computer that orders deck commands for a room (`SelectaClock.exe` for the creator, inside the app after a handoff).
- **Vault**: the website's store of members' audio files, encrypted on the client before upload.
- **Pool**: the website's library. Track metadata and analysis that every member can search. It is shared by design.
- **fileSha**: SHA-256 of a file's exact bytes. **audioSha**: SHA-256 of the audio payload with tags stripped, per format. They are different keys with different jobs.
- **Member key**: a scoped API key (`playlists:read`, `playlists:write`, `library:read`, `library:write`, `vault:read`, `vault:write`) that a local program presents as a bearer token.
- **Read** means the file was opened. **Inferred** means concluded from what was read and not proven. No production service was called for this spec or its review.

## What exists today

Website facts are from `origin/main` of the website repository (last commit 2026-12-17, `028a4d2`).

### The website and its Convex project (read)

| Fact | Where (`origin/main`) |
| --- | --- |
| Production Convex `upbeat-cormorant-912`, site on Vercel at trackselecta.com, sign-in by Clerk | `HANDOFF.md`, `scripts/vercel-build.mjs:20` |
| **Every merge to `main` deploys production**, website and Convex together, through Vercel's Git integration. Activated 2026-09-16. The doc still asks for one ordinary merge to be verified (issue #104) | `docs/deployment.md:268-298`, `scripts/vercel-build.mjs` |
| Membership is by invite. Tiers that exist: super admin, member, inviter. Observer is named and not built. A member sees their own library, the whole pool, and vaults shared with them | `docs/access-tiers.md:30-38` |
| Friends: `friendships`, `friendRequests`, `friendInvites` and the functions in `sharing.ts` | `packages/schema/convex/schema.ts:28-67`, `sharing.ts` |
| Groups with roles, join links, group music and group playlists | `schema.ts:69-90`, `groups.ts` |
| Playlists are `crates` with ordered items, `crateShares` (viewer or editor) and `crateRevisions` (history, restore). Sharing a playlist grants references only | `schema.ts:140-190`, `docs/playlist-collaboration.md` |
| Vault: blobs deduped by `fileSha` with a server-checked `ciphertextSha`, folders, entries, upload sessions, folder shares with four gates (exists, metadata, analysis, audio), one transfer row per retrieval, a takedown denylist, an audit log | `packages/schema/convex/lib/vaultTables.ts`, `docs/vault-and-sync.md`, decisions D19, D29, D66 |
| Vault bytes are in Convex file storage. A separate AWS bucket for live audio is planned and not built. An AWS archive bucket for backups exists (D33) | `docs/deployment.md:461-466` |
| A daily GitHub workflow runs `convex export --include-file-storage`, so every backup copies every vault byte | `.github/workflows/convex-backup-export.yml:6,67` |
| Device login. The client mints a key locally and POSTs its digest to `https://trackselecta.com/api/mcp/connect`. It gets back a device code, a short user code, a signed token and the Convex URL. The browser opens `/library/keys/connect?request=<token>`. **The member types the user code there and ticks the scopes.** All scopes start ticked, writes included for a contributor. The client cannot ask for scopes. The page is worded for the MCP ("Connect the local MCP", "run `selecta-mcp login`"). The client polls `GET /api/key/login/status` with the device code | `apps/web/app/api/mcp/connect/route.ts`, `apps/web/app/library/keys/connect/connect.tsx:28-40,163-169`, `apps/mcp/src/login.ts`, `packages/schema/convex/apiKeys.ts:286-415`, `http.ts:247` |
| Key limits: 16 live keys per member, a key from device login expires in 90 days, the approval window is 5 minutes | `apiKeys.ts:53-67` |
| HTTP routes for key holders: `/api/key/{context,revoke,login/status}`, `/api/playlists/{list,listGroups,listGroup,get,history,revision,collaborators,create,edit,restoreRevision,grant,setDeleted}`, `/api/library`, `/api/track`, `/api/tracks`, `/api/vault/{upload,list,download}`. There is no friends route | `http.ts:247-895` |
| `/api/vault/upload` needs both `vault:write` and `library:write`, and its `start` step takes a `track` record. | `http.ts:747,766` |
| A local MCP server (`apps/mcp`, 0.5.1) with search, track detail, import, vault list, upload and verified download. | `apps/mcp/src/login.ts:15,56-75` |
| No PostHog anywhere in the website repo | `git grep -i posthog origin/main` returned nothing |

Inferred: production runs everything on `origin/main`, including the group playlist routes merged on 2026-12-17 (#153), because merges deploy themselves. Not proven: no production call was made, and #104 still wanted one ordinary merge verified. The MCP login and an upload and download round trip were verified on production on 2026-09-02 and 2026-08-19 (`HANDOFF.md`).

### Desktop to cloud: code that exists (read)

`docs/Connections.md:189` says of all of it: "Live account access, identity verification, world connections and paid services remain unverified." The packaged desktop has only run this code against offline fixtures.

| What | How | Where |
| --- | --- | --- |
| Browse Selecta playlists (mine, shared with me, groups) | User pastes a `https://<name>.convex.site` address and a member key. Key lives in Rust memory only, cleared on disconnect or quit | `src-tauri/src/services/selecta.rs:59-86,101-134,177-193`, `docs/Connections.md:113-133` |
| Download group audio into `Data/Selecta` | `POST api/vault/download {groupEntryId}`, fetch ciphertext from `<name>.convex.cloud`, verify, decrypt, verify plaintext SHA-256. 1 GiB per file | `src-tauri/src/services/selecta/group.rs`, `vault.rs:13-14,81-102` |
| Browser build: vault list, upload, download | The website Worker proxies `/api/vault/{list,upload,download}` to the hardcoded production Convex. Key is typed into the tab | `web/worker.mjs:32,46`, `web/vault-transfer.mjs:5` |
| Track identity | The desktop's track ID is SHA-256 of the file bytes, which is the website's `fileSha` | `engine/src/track.rs:255-265,531` |

### Desktop to cloud: not there

- **No desktop sign-in to the website.** The only path is the pasted address and key. Nothing is saved between launches.
- **No desktop upload to the vault.** Only the browser build and the MCP upload.
- **No playlist write-back.** `selecta.rs:133` refuses everything except reads.
- **The "Selecta account" in the profile menu is a different, third service.** `src/account.ts:25` points at `https://friends.selecta.basicbit.net/`, a Cloudflare Worker with a D1 database and Clerk device sign-in (`Friends/worker.mjs`, `Friends/schema.sql`). It is shown only in builds made with `VITE_SELECTA_FRIENDS=true` (`src/caption.tsx:347`). Inferred: it has never been deployed. The repo holds only `Friends/wrangler.example.jsonc` with placeholder IDs, and no build script or workflow sets the flag. Its tables duplicate the website's members and friends tables.
- **Hosted rooms** are a local pilot only: `Hosted/broker.mjs` starts one Rust clock per room, behind `VITE_SELECTA_HOSTED=1`, with a test gateway (`Hosted/README.md`).

### Rooms (read)

- Relay Worker `selecta-rooms` at `selecta-rooms.basicbit.net`, two Durable Object classes: `Room` (one per room, forwards sockets) and `Directory` (public room list) (`Rooms/wrangler.jsonc`, `Rooms/worker.mjs`).
- The room code never reaches the relay. The app derives a room identifier and an encryption key from it. The leader's computer runs the clock and every computer mixes locally (`docs/Rooms.md:134-138`).
- **A room's code is not permanent.** Each clock start makes a new random code (`room/src/stage/edge.rs:41-43`, `clock.rs:63-64`). Passing leadership produces a new code ("Copy the new room code for anyone joining later", `docs/Rooms.md:106`). Removing a DJ replaces it (`docs/Rooms.md:116`).
- Traffic: a remote person sends about 190 messages a second, which is 684,000 messages an hour. Cloudflare bills incoming WebSocket messages 20 to 1, so that is about 34,200 billed requests an hour, and a two-DJ room costs $0.011 an hour after included usage with 2.8 GB of audio through the relay. The relay needs Workers Paid (`docs/Rooms.md:156-165`).

### Usage reporting (read)

- The client posts single JSON events to PostHog's capture endpoint. No SDK, no autocapture, no replay (`docs/Usage-analytics.md`).
- Off by default. Two independent switches: share with Selecta, and send to your own PostHog project (`docs/Privacy.md:28-38`).
- The native sender allows a fixed list of events and checks every property against a fixed list. Location lookup is disabled (`src-tauri/src/analytics.rs:48-95`).
- Identity: a random guest ID, or `account:<analyticsId>` when signed in. The analytics ID comes from the Friends service (`src/analytics-runtime.ts:53-56`), so the signed-in path cannot run in any current build.
- Configuration is two build variables, `VITE_SELECTA_POSTHOG_REGION` and `VITE_SELECTA_POSTHOG_TOKEN`. Vite and Cargo must both see them (`analytics.rs:22-30`). `.github/workflows/release.yml` sets neither.
- So a release built by the workflow, which is how releases are published, has no Selecta reporting and the switch is hidden. Inferred: a local build where only Vite sees the variables shows the switch and still sends nothing.

## Design

### 1. One Convex deployment: the website's

**Recommendation: reuse the website's Convex project. Create nothing new.** The desktop repo has no Convex code of its own (`package.json` has no convex dependency), so within these repos "the existing one" and "the website one" are the same thing.

Reasons from the schema:

- Every table this workstream asks for is there: `members`, `friendships`, `friendRequests`, `friendInvites`, `groups`, `crates` with `crateShares` and `crateRevisions`, the vault tables, `apiKeys`, `mcpLogins`, `takedowns`.
- The desktop's track ID is the website's `fileSha`, the key the vault already dedupes on. No mapping layer is needed.
- The desktop and browser builds already carry clients written to this deployment's routes.
- Sharing checks join members to friends to grants in one transaction. A second deployment could share the Clerk sign-in but would hold its own member and friend rows, need cross-deployment calls for every grant, and give a takedown two places to reach.

Rejected:

- **A new, small deployment for the desktop.** This is the strongest alternative and its case is real: desktop features would not wait on the website repo's process, a desktop bug could not touch the vault, and desktop users would not need to be admitted to a trusted circle that can search each other's library. It loses because the features asked for (tracks, playlists, sharing between people) are exactly the data that lives in the website's tables. A second deployment would recreate members and friends, which is the mistake the Friends service already made once. If the desktop ever needs open sign-up, the answer is the observer tier the website already names, in the same deployment.
- **Deploying the Friends Worker (D1).** Same duplication, and it has no path to playlists or the vault.
- **Moving the website's data into a fresh, smaller schema.** The website's breadth (analysis pool, grids, waveforms, rekordbox import) costs this plan nothing: the desktop touches about ten tables through HTTP routes and ignores the rest.

Consequences to accept:

- The desktop becomes a client of the website repo. New routes are written and tested there.
- **A website merge is a production deploy.** Every stage below that changes the website ends in a merge only the owner makes.
- A desktop user who signs in is a website member. They can search the pool and their imports join it. Signing in is joining that circle, not creating a private account.

### 2. What stays on Cloudflare, what moves to Convex

| Concern | Home | Why |
| --- | --- | --- |
| Room sockets, audio pages, timing, deck commands, cursors | Relay Worker (stays) | Convex runs functions on documents; it does not forward sockets. At 684,000 messages an hour per remote person, Convex function calls at $2 per million would cost about $1.37 an hour per person, against $0.011 for a whole two-DJ room today. Every message would also wait on a database transaction |
| End-to-end encryption | Clients (stays) | The relay must stay unable to read a private room |
| Live public room list | Relay `Directory` object (stays) | It lives and dies with the leader's connection. Moving it adds a second heartbeat with no gain |
| Static website `selecta.basicbit.net` and its vault proxy | Worker `selecta-web` (stays) | 60 lines, works |
| Accounts, device sign-in, keys | Convex | Exists |
| Friends | Convex | Exists on the website; the desktop needs key routes |
| Saved rooms | Convex (new, one table) | See decision 3 |
| Library and playlist metadata, playlist sharing | Convex | Exists |
| Vault entries, sharing grants, takedowns | Convex | Exists |
| Vault bytes | Convex file storage now, object storage later | See decision 4 |

So after this plan there are two Workers (relay, website) and one Convex project. The Friends Worker and its D1 schema are deleted from the repo.

Rejected: moving the relay into Convex (cost and latency above); moving the website's static hosting to Vercel beside trackselecta.com (no benefit, a second deploy path to learn).

### 3. Cloud rooms

What the architecture allows:

- A room needs one clock, and audio for a deck comes from a computer that has the file. With nobody connected there is nothing to play and nobody to hear it.
- The code changes whenever the clock moves or someone is removed. So a room that outlives a session cannot be "a code". It has to be a record that points at the current code.

**Recommendation: saved rooms in Convex.**

- One new table `rooms`: `ownerId`, `name`, `memberIds` or a `groupId`, `code` (the current one, or empty), `leaderSeenAt`, soft delete. Reads and writes only for the owner and listed members.
- The desktop lists "My rooms". Opening one: if the row has a code and the leader was seen in the last 90 seconds, join with that code. Otherwise start a room exactly as today (fresh code) and claim the row with it. The claim is one Convex mutation that fails if someone else is already live, so two people opening at once end up in one room.
- The leader's app refreshes `leaderSeenAt` every 60 seconds and rewrites `code` after a handoff or a removal. Closing the room clears it.
- A saved room that is live is the invitation. Members see "open now" beside it. This plan adds no separate presence or invitation tables.
- This covers the common two-computer case: one computer opens a saved room, another on the same account sees it and joins with no pasted code.

No change to the relay or the room protocol is needed, and the desktop does not need to start a room with a supplied code.

Honest cost: a saved code is readable by the service operator, who also runs the relay. For saved rooms the property "the operator cannot read a private room" becomes "the operator has promised not to". Ad hoc rooms with a code sent out of band keep the full property. Say this in `docs/Privacy.md` and in the room dialog in one line. Sealing the code to each member's device key (`src-tauri/src/desk/sharing/identity.rs`) would restore it. Do that only if someone asks.

A removed DJ: removal replaces the code, and the leader must also drop them from `memberIds`, or they simply read the new code. The removal flow has to do both.

**Not recommended now: a hosted always-on peer.** Feasible: the pilot runs a headless Rust clock per room (`Hosted/broker.mjs`, 4 rooms per broker, a clock exits after 30 s with no DJ). But:

- "The host can read shared audio and room commands in memory" (`Hosted/README.md`). Relay-blind encryption ends for that room.
- It is a native process. It cannot run in Convex and does not fit a Worker. It needs a rented machine, a gateway with real authentication, process limits and an alarm, for a pilot that today has "no automatic recovery from a lost host".
- It still plays nothing unless a connected DJ supplies audio, or it is given vault read access and becomes a server that streams members' music.

Revisit only if a room must keep playing after its last DJ leaves.

### 4. Tracks in the cloud, sharing tracks and playlists

**Storage.** Keep the vault format as built: the client encrypts in 1 MiB AES-256-GCM chunks with key material the server derives per blob, the server stores only ciphertext, and the desktop already decrypts this format. Add desktop upload (stage 2). The server can derive every key, so this is protection against a leaked bucket, not against the operator.

**Dedupe.** Already correct: one blob per `fileSha`, and the server only links a duplicate when the ciphertext it received hashes to the stored blob's `ciphertextSha`. A client can never claim a blob by naming a hash. Two purchases of one track with different tags are different bytes and are stored twice; that is intended.

**Private tracks.** The desktop marks tracks private and new tracks start private. Rule: a private track is never uploaded by a batch action. Uploading one requires choosing that track by itself, and the confirmation says what is stored.

**Access grants.** Use what exists:

- Playlist share (`crateShares`): the other member sees order and track references. Their app matches references to their own files. No audio moves.
- Group audio: a member adds a vault entry to a group; group members may download that exact file. The desktop already has the download side.
- Folder share to a friend (`vaultShares`, four gates): exists on the website, and `/api/vault/download` with an `entryId` already serves audio "you own or that was shared with you". Downloading a friend's shared folder from the desktop is the same code path as "get from my vault".

**Bandwidth and cost.** Prices read from the vendors' pricing pages on 2026-12-24; file sizes are typical values, not measured here.

| Item | Number |
| --- | --- |
| Typical file | MP3 320 kbit/s about 12 MB; FLAC about 40 MB; WAV or AIFF about 70 MB for a 6 to 7 minute track |
| Convex Professional | $25 per developer per month; 100 GB file storage included, then $0.03 per GB-month; 50 GB egress a month included, then $0.12 per GB |
| Convex Free and Starter | 1 GB file storage and 1 GB egress a month. Free is a hard cap; Starter charges $0.033 per GB-month and $0.132 per GB past it. 1 GB is about 25 lossless tracks |
| 1 TB vault on Convex Professional | $25 plus about $27 a month storage. Each 100 GB pulled back down costs about $12 past the included egress |
| Same 1 TB on Cloudflare R2 | $18.50 a month at $0.0185 per GB-month (accounts opened before 2027 pay $0.015 until 2027-03-15), egress free |
| Convex upload limit | No size limit, but one upload POST must finish in 2 minutes. A 70 MB WAV needs about 4.7 Mbit/s of sustained upload; a 1 GiB file needs about 72 Mbit/s |
| Daily backup export | The existing workflow exports all file storage every day. Convex counts backups in file storage. Whether a CLI export is billed as egress was not found in the docs. At 100 GB a day it would be about $350 a month if it is |

**Recommendation:** stay on Convex file storage through the pilot (under 100 GB total), and check the backup export line on the first Convex invoice after uploads start. Before opening uploads beyond a handful of members, move bytes to object storage with multipart upload. R2 or S3 is the owner's call: R2 has free egress, and downloads are the dominant cost of a sharing product; S3 is where the website's plan, its backup archive already is. The blob format does not change either way.

No per-member quota while membership is invite-only (website decision D20: metered, not restricted). Instead, one alarm on total stored bytes at 80 GB that emails the owner, shipped with stage 2.

**What to build, recommended:**

1. Your own vault first: your tracks on every computer you sign into. This is the headline.
2. Playlists share references only. Already the website's rule.
3. Audio crosses accounts only through the grants the website already has: invite-only groups (wired) and folders shared with a friend (download only, when asked for). No public links, no share-by-URL, no anonymous retrieval. The desktop adds no new way for bytes to cross accounts.
4. UI text says what each action does: "Keep in vault", "Share playlist", "Add to group". No marketing line about sharing music.

Rejected: new friend-to-friend transfer mechanics in the desktop (rooms already do it live, the website already does it at rest); server-side audio fingerprint checks.

### 5. PostHog

**Captured today:** see "Usage reporting" above. The design is sound and should not be loosened: opt-in, fixed event list, no titles, paths, room codes or errors, no SDK.

**What is wrong today:**

1. CI release builds carry no token, so the feature is off in every shipped build (read from `release.yml`).
2. The signed-in identity depends on the Friends service, which will not exist.
3. `docs/Usage-analytics.md` requires a live validation against a separate test project before production reporting is enabled. No record that it was done.

**Recommendation:**

- Pass the two variables to the build step in `release.yml` from GitHub repository variables. The token is a public project token that ships in the client, so a variable, not a secret. Add a line to Help → Diagnostics saying whether reporting is configured, so a build can be checked without reading the binary.
- Drop the signed-in identity for now. When the Friends service is deleted, reporting uses the guest ID only. Linking one person across devices needs a new server field and a deploy, and no question asked today needs it. Add it back when one does. Update `docs/Privacy.md` to match.
- Add events only with the feature they measure and only when there is a question to answer. For this plan that is three: `account_connected`, `vault_upload` (result; size bucket), `vault_download` (result; size bucket). Extend the allow-list in `analytics.rs` and the same list in `analytics-core.ts`; an event not on both is dropped.
- No server-side capture from Convex. Consent lives on the client; a server event would report people who never opted in.
- No PostHog on trackselecta.com. It has none today and that is fine.
- `docs/Privacy.md`: add a "Selecta account" section (what the account service stores: Clerk identity, display name, the computer name sent at sign-in, friends, playlists, vault entries, library entries visible to other members, key use times), state that saved rooms store a room code readable by the operator, and replace "a Selecta online playlists address you enter yourself" in "Optional services".

Cost: PostHog's free allowance is 1,000,000 events a month with 1 year of retention (read from its pricing page). Alpha volume is far below that. Note that the client's events create person profiles (it sends `$set` and never sets `$process_person_profile: false`), so PostHog counts all of them, guests included, as identified events. Those have their own free first million. Nothing to change at this scale.

Rejected: the PostHog SDK, autocapture or session replay (each would break the promises in the privacy page); reporting on by default.

## Staged plan

Sizes: S is under a day, M is one to three days, L is a week or more, for one implementer with review. Each stage ships on its own. "Website merge" always means a production deploy made by the owner.

### Stage 0, any time (S): make usage reporting real

- `release.yml` passes the two PostHog variables; Diagnostics shows "Usage reporting: configured / not in this build"; the live validation in `docs/Usage-analytics.md` is run once against a test project.
- Files: `.github/workflows/release.yml`, the Diagnostics view, `docs/Usage-analytics.md`.
- Open questions: the two repository variables, a PostHog test project, retention and a deletion contact.
- Verified by: a CI build on a second profile, opt in, see `app_opened` in the test project; opt out, see nothing more.

### Stage 1 (M): sign in to Selecta from the desktop

Replace the pasted address and key with the website's existing device login. No website change, no deploy.

- Flow, as `apps/mcp/src/login.ts` does it (about 300 lines of TypeScript, the reference to port to Rust):
  1. Mint a key locally (`sk_` plus 40 characters of the URL-safe alphabet; the first 8 are the visible prefix; see `packages/schema/convex/lib/apiKey.ts:38-60`). Hash it as SHA-256 of `selecta/api-key/1 <key>`, hex.
  2. `POST https://trackselecta.com/api/mcp/connect` with `{keyHash, prefix, name}`. `name` is "Selecta on <computer name>", 60 characters at most.
  3. Check the returned Convex URL equals the constant production deployment. Refuse anything else.
  4. Show the user code in the app and open `https://trackselecta.com/library/keys/connect?request=<token>` in the browser. The member types the code there and approves.
  5. Poll `GET https://upbeat-cormorant-912.convex.site/api/key/login/status` every 2 seconds with the device code as bearer. 401 means not yet. Stop after 5 minutes with "Sign-in was not approved in time."
  6. On approval call `GET /api/key/context` and read the scopes that were granted.
- **Two warts of not changing the website, stated to the user rather than hidden:**
  - The browser page says "Connect the local MCP". The desktop says, before opening it: "Your browser will open a Selecta page that mentions MCP. Enter this code there."
  - The member chooses the scopes and all start ticked. The desktop cannot ask for read-only. It works with any key that has `playlists:read`, shows what was granted ("This sign-in can also upload and edit playlists"), and never uses a write scope in this stage.
- The desktop cannot tell "not a member" from "has not approved yet". The browser tells the person ("SELECTA membership is required to connect"); the desktop just times out.
- The service address becomes a constant. Keep the storage-host check as it is.
- "Stay signed in on this computer": save the key with the same Windows protection the Beatport grant uses (`src-tauri/src/protected.rs`). Off by default; portable copies never save. This matters for more than convenience: a member may hold 16 live keys, so a fresh key at every launch would lock them out within weeks unless each is revoked.
- Sign out, and quit without "stay signed in", call `POST /api/key/revoke` and clear the key. A 401 on any later call (the key expired after 90 days, or was revoked on the website) signs the desktop out with "Sign in to Selecta again."
- UI text: "Sign in to Selecta" / "Signed in as <name>" / "Sign out". Remove the address and key fields.
- Files: `src-tauri/src/services/selecta.rs` (new `login`, `poll`, `logout` ops; constant origin), new `src-tauri/src/services/selecta/login.rs`, `src-tauri/src/protected.rs` (reuse), `src/selecta.tsx` (replace the connect form), `docs/Connections.md`, `docs/Privacy.md`.
- Verified by: Rust unit tests against a local fake of the four endpoints (approve, time out, wrong deployment URL returned, revoked key, key without `playlists:read`), the existing lab fixtures still passing. Then the owner signs in once with his own account, in his own browser: playlists list, one group download, sign out, and the key shows as revoked under Keys on the website. That manual run is the first time any of the desktop's Selecta code meets production, so expect to fix what it finds.
- Optional follow-up, a website merge: let `startLogin` carry a client name and requested scopes, and reword the page. About 30 lines. Removes both warts. Not required to ship.

### Stage 2 (M): keep a track in your vault from the desktop

- A track's row menu gains "Keep in Selecta vault"; a playlist gains "Keep playlist in vault" (skips private tracks and says how many). Shows count and total size before starting, like the group download does.
- Needs a key with `vault:write` and `library:write`. If the key lacks them the desktop says "This sign-in doesn’t allow that yet. Open Selecta and choose Allow."
- Upload uses the existing `POST /api/vault/upload` operations (`ensureFolder`, `start`, `attach`, `commit`, `discard`). Encryption is the mirror of `vault.rs::open`. The `track` argument needs the website's `audioSha`; compute it by running the website SDK's `prepareFile` in a webview worker, as `web/vault-transfer.mjs` does, and pass only that JSON to Rust. The key and the network calls stay in Rust.
- "Get from vault" on another computer: list (`/api/vault/list`) and download with `{entryId}`, reusing the group download code path. A cloud mark on library rows that are in the vault.
- Ships with the storage alarm (80 GB total, email to the owner). That part is a website merge.
- Files: `src-tauri/src/services/selecta/vault.rs`, `selecta.rs`, `src/selecta.tsx`, library row menu, `web/vault-transfer.mjs` (share the prepare step), website repo for the alarm, docs.
- Verified by: a round trip in Rust tests (encrypt, decrypt, same SHA-256), a refused duplicate with a wrong ciphertext digest against the development deployment, then one real 70 MB file from one computer to another.
- Known ceiling: the 2-minute upload limit fails large files on slow uplinks. Show "This file is too large for your connection right now" rather than retrying. Stage 5 removes it.

### Stage 3 (S to M): friends on Convex; delete the Friends service

- Website merge: key-authenticated routes `/api/friends/{state,request,accept,decline,remove}` over the existing `sharing.ts` functions, with new scopes `friends:read` and `friends:write`.
- Desktop: point `src/account.ts` at those routes with the stage 1 key; remove its device login; show the Friends panel whenever signed in; delete the `VITE_SELECTA_FRIENDS` flag, the `Friends/` folder, the `friends.selecta.basicbit.net` entry in the Tauri CSP, and the `account:` identity in `src/analytics-runtime.ts`.
- Verified by: website function tests for each route; two accounts on two computers: request, accept, remove.
- If nobody needs friends in the desktop before saved rooms, do only the deletions here and let stage 4 use groups.

### Stage 4 (M): saved rooms

- Website merge: `rooms` table and `/api/rooms/{list,save,claim,release,remove}`, scope `rooms`.
- Desktop: "My rooms" above "Start a room"; join or start-and-claim as in decision 3; heartbeat; rewrite the code after handoff and removal; drop a removed DJ from the room's members.
- Files: website schema and routes; desktop B2B panel, room start and handoff paths in `src-tauri/src/desk/`, `docs/Rooms.md`, `docs/Privacy.md`.
- Verified by: one computer opens a saved room, a second on the same account joins with no code typed; both open at the same moment and land in one room; leadership passes and a third computer still joins; a removal rotates the code and the removed account can no longer read it; the leader's app is killed and the room is claimable 90 seconds later.

### Stage 5 (L): object storage for vault bytes

- Only when the vault nears 100 GB or the 2-minute limit is hurting real uploads.
- Website merge: bucket, multipart upload, short-lived signed URLs, migration of existing blobs, bucket alarm. Desktop: accept the new storage host in `vault.rs::storage` and upload in parts.
- Verified by: a 1 GiB file over a 10 Mbit/s uplink completes and resumes after an interruption; every migrated blob's `ciphertextSha` re-checked.

### Not planned

Hosted always-on rooms; new audio transfer mechanics; presence and room invitation tables (a live saved room covers both); cross-device analytics identity; playlist write-back from the desktop (the website editor exists; add when someone asks); sealing room codes to device keys; a remote MCP; unifying the two domains.

## Risks

- **A website merge is a production deploy**. Stages 2 to 5 each need one. No agent merges there.
- **The desktop's Selecta client has never met production.** Stage 1's manual run is the first contact. Budget for it.
- **Deployed state is unverified.** No production call was made. Stage 1 depends on the device login and playlist routes being live, which the deploy-on-merge setup makes likely and does not prove.
- **Signing in is joining a shared library.** Desktop users become members who can search the pool.
- **The website is invite-only.** Every desktop user who wants the cloud needs an invite.
- **Convex plan limits.** On Free or Starter the vault holds about 1 GB.
- **Backup export may bill egress** for every vault byte every day. Check the first invoice.
- **Upload time limit.** Large lossless files fail on slow uplinks until stage 5.
- **Saved room codes are visible to the operator.**
- **Saved member key on disk**, and it usually carries write scopes because the browser ticks them all. A stolen Windows profile can read, upload and edit playlists until the key is revoked or expires at 90 days. Mitigation: off by default, Windows-protected, visible and revocable under Keys.
- **Two repositories, one release.** A desktop build can ship calling routes production does not have yet. The desktop treats a 404 from a new route as "not available yet", never as an error dialog.
