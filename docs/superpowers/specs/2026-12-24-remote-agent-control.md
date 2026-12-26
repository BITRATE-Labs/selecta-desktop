# Remote agent control

**Proposal, 24 December 2026.** Written against commit `259c6a1` (release 0.7.12). A separate build is extending the local agent API (rooms, settings, a start-up grant, a local stdio MCP server) at the same time. That work is not in this checkout, so line numbers in `src-tauri/src/desk/agent.rs` will drift and several choices below depend on what it lands.

## Summary

1. An agent on another machine can drive a Selecta desktop without the desktop opening a port: the desktop dials out to the existing room relay and the remote side proves a **remote key** you copied from the desk. The relay can neither read nor forge commands.
2. That is stage 1 (size M, or L if the other build's MCP server is not Rust). It needs no account, no new cloud service and no relay deploy. It serves one case: an agent running on another Windows PC of yours. It does **not** reach hosted agents or MCP clients that connect by URL, and it is **not** OAuth.
3. Those clients need a hosted middle, because none of them can run our lane code. Stage 2 is a small hosted bridge that exposes the same API at an HTTPS address, with the credential held by the MCP host. Stage 3 adds Selecta's own OAuth sign-in on top of the bridge, for clients that do not go through such a host or for other people's desks.
4. A hosted middle is trusted up to the grant the desk gave it. That limit cannot be engineered away for standard MCP clients, which cannot sign or seal a tool call.
5. The desk is always the authority: it holds the level (Off, Watch, Play) and the expiry, shows "Remote agent" in the title bar, and has one **Stop**. A remote session cannot change agent access, quit or update the app, or press arbitrary buttons.
6. Remote control drives a Selecta that is already running. Nothing here starts a closed app.

**CLI, MCP or something else?** One API, thin clients. The API is the route table in `agent_route`. Today's clients are the loopback HTTP server and the PowerShell CLI (`Scripts/agent.ps1`); the other build adds a stdio MCP server. This spec adds transports, not a second API: the same `method, path, body` travels over a relay lane (stage 1) or a hosted bridge (stage 2).

## Terms

- **Desk**: one running Selecta desktop app.
- **Local agent API**: the loopback HTTP API in `docs/Agent-control.md`.
- **Level**: Off, Watch (read) or Play (read, load, move controls). The same three for local and remote.
- **Relay**: the Cloudflare Worker at `selecta-rooms.basicbit.net` that pairs encrypted room connections (`Rooms/worker.mjs`).
- **Lane**: one paired, encrypted connection through the relay.
- **Remote key**: a 20-character secret copied from the desk. Whoever holds it can open a lane to that desk at the level the desk set, until it expires or you press Stop.
- **Bridge**: a hosted server that both the desk and an HTTPS client dial, and that can read what passes through it. The relay is not a bridge: it cannot read a lane.
- **MCP**: Model Context Protocol, the tool protocol agents use. **stdio MCP** runs as a local process; **remote MCP** is an HTTPS endpoint.
- **Cloud room**: per the sibling proposal `2026-12-24-cloud-platform.md`, a saved room that the first DJ to arrive leads. That proposal recommends against a hosted always-on clock.

## What exists today

Marked **read** (the file was opened and the claim checked, by the author and again in review) or **inferred** (follows from what was read, not tested).

### In this repo

| Fact | Where | |
| --- | --- | --- |
| Local API is loopback HTTP, token in the path, off at every start | `src-tauri/src/desk/agent.rs:1-5`, `docs/Agent-control.md:13-21` | read |
| Levels `Off < Watch < Play`, `Edit` reserved and never offered | `agent.rs:27-36`, `agent.rs:1626-1629` | read |
| Binds `127.0.0.1` only, drops non-loopback peers | `agent.rs:1498`, `agent.rs:1524` | read |
| `Host` header must equal the bound address. This stops DNS rebinding. It does **not** stop a tunnel the user sets up on purpose | `agent.rs:1389-1392` | read |
| Token is 32 hex characters, stored with the port in `agent-local.json` in the profile, plain JSON | `agent.rs:1484-1506` | read |
| Limits: 8 connections, 64 actions per `/do`, 50 requests/s, 64 KiB body | `agent.rs:19-23`, `agent.rs:1448-1462` | read |
| Stop drops to Watch and issues a new token; Off closes the port and issues a new token | `agent.rs:1612-1653` | read |
| Routing is one function, `agent_route(method, rest, body, shared) -> (status, json, summary)`. It is not yet transport-neutral: it takes the HTTP listener's `Shared` (token, stop flag, rate bucket), reads one global level, and blocks its thread for long reads (`/events` up to 30 s, `/wait` up to 60 s, app commands up to 5 s, one at a time) | `agent.rs:1655-1745`, `:137-172`, `docs/Agent-control.md:138-155` | read |
| Named commands are an allowlist of three (`phones`, `midi_view`, `dual`); library, device, MIDI, settings, account and room commands are refused by name | `agent.rs:1289-1326` | read |
| Engine ops refused for agents: internal, deck handoff, grid edits, stem quality | `agent.rs:1278-1287` | read |
| `/click` presses any button that opts in with `data-agent` | `docs/Agent-control.md:106-121` | read |
| Changes are tagged `agent` or the human input type in a 1,024-event ring, but only while the local level is not Off | `agent.rs:56-73`, `agent.rs:183-211` | read |
| Each request is logged as method, endpoint, result. Never a search string or track id | `agent.rs:1472-1479` | read |
| Library reads never return file paths; `/state` marks private tracks | `docs/Agent-control.md:123-126`, `agent.rs:1784-1790` | read |
| The local CLI reads the profile address without printing it, no redirects, no proxy. It offers only `state`, `controls`, `visuals`, `ui`, `preview`, `take`, `click`. It cannot load a track, send `/do`, search the library or read events | `Scripts/agent.ps1:5`, `:13-20`, `:33-35` | read |
| UI: level buttons, Copy agent address, Stop agent | `src/agent-control.tsx` (119 lines), `src/agent-app.ts` (79 lines) | read |
| Feature flag `agent` gates all of it | `src-tauri/src/flags.rs:18`, `:34` | read |
| The desk already dials out over TLS WebSocket to the relay; headers carry a room id digest, never the code or key | `room/src/stage/edge.rs:1-2`, `:124-136` | read |
| Room code is 100 random bits as 20 symbols; room id and key are separate SHA-256 derivations of it | `edge.rs:35-55`, `:92-113` | read |
| Lane encryption: XChaCha20-Poly1305, 24-byte random nonce, associated data = host challenge + direction + sequence number. A replayed, reordered or cross-session frame fails to open. The key is static for the life of the code: no forward secrecy | `room/src/link.rs:86-153` | read |
| Mutual proof of the key by challenge and response, then a version exchange. `authenticate` takes the `Build` to exchange as a parameter | `link.rs:186-259`, `room/src/version.rs:108-134` | read |
| Relay roles: `lead` holds one socket per room, `guest` dials in, the relay tells the lead, the lead opens a `peer` socket for that lane within 10 s | `Rooms/worker.mjs:151-162`, `:252-298`; `edge.rs:198`, `:380-393`, `:516` | read |
| The relay does check the shape of a lane: binary frames only, the first frame from the lead side exactly 32 bytes and from the guest side exactly 72, every later frame at least 40 bytes and at most 2 MiB. Anything else closes both ends. A lane that reuses `link.rs` unchanged meets all of these | `Rooms/worker.mjs:299-300`, `:396-410` | read |
| The relay answers the text `ping` with `pong` on any socket without running the room object | `Rooms/worker.mjs:228-230` | read; that it costs nothing is from Cloudflare's hibernation page, read today |
| Relay limits: 180 connection attempts and 10 new leads a minute per address, 40 lanes a room, a lead with no lanes closed after 30 minutes | `Rooms/worker.mjs:26-28`, `:321-331`, `Rooms/wrangler.jsonc`, `docs/Rooms.md:167-181` | read |
| The relay stores no identity and cannot read private-room traffic. Its request logging is on at full sampling | `docs/Rooms.md:134-136`, `Rooms/wrangler.jsonc` (`observability`) | read |
| A local relay for tests: `SELECTA_ROOMS_LOCAL=127.0.0.1:<port>` | `edge.rs:21-34` | read |
| Each desk has an Ed25519 device key, sealed with Windows DPAPI in `room-device.key`; signing is domain-separated | `src-tauri/src/desk/sharing/identity.rs:8-61`, `src-tauri/src/protected.rs:10` | read |
| "Selecta account sign-in" on the desktop is a service address plus a pasted read-only member key, held in memory. It is not OAuth and proves nothing a hosted server could check | `src-tauri/src/services/selecta.rs:59-86`, `:177-221`; `docs/Connections.md:115`, `:133` | read |
| Earlier guidance: live control "must go through the same ownership checks, edit checks and deliberate Play gesture as the desktop" | `docs/Next.md:32` | read |
| The phone companion proposal wants "a new, isolated WSS rendezvous route for pairing and small control messages" | `docs/superpowers/specs/2026-12-24-mobile-companion.md:42` | read |

### Hosted MCP hosts

A hosted MCP host signs a person in, holds credentials and forwards tool calls from agents to MCP endpoints. The host whose documentation was read on 24 December 2026 can do the MCP OAuth flow itself or send a stored key, can ask for approval per tool, and opens and closes a connection for each call. So a host can be a client of this design, but not the thing a desk stays connected to.

### External facts checked on 24 December 2026

- **MCP**: the current protocol revision is **2026-07-28** (read: the versioning page). Each request states its version and there is no initialisation handshake; revisions up to 2025-11-25 used one. `server/discover` is a mandatory request. The 2026-07-28 authorisation page (read) requires: an OAuth 2.1 authorisation server; Protected Resource Metadata (RFC 9728) on the MCP server; clients send the `resource` parameter (RFC 8707) and servers check the token's audience; client ID metadata documents SHOULD be supported; **Dynamic Client Registration is deprecated**, kept only for old authorisation servers; clients validate the `iss` response parameter (RFC 9207) and servers SHOULD send it. Not read: its sub-pages on client registration, discovery and security considerations, and the Streamable HTTP transport page.
- **`cloudflare/workers-oauth-provider`** (read: its README): MIT licence; you implement `/authorize`, sign-in and consent, and you enforce scopes; it implements discovery, token and revocation endpoints, RFC 9728 metadata, client ID metadata documents and registration; it needs a KV namespace; it names the 2026-07-28 MCP authorisation revision as supported. The default token lifetimes the first draft quoted (3,600 s and 30 days) were **not confirmed**.
- **Cloudflare Durable Objects** (read: the WebSocket hibernation page): duration is not billed while an object hibernates with sockets connected, and automatic ping and pong do not interrupt hibernation. How soon an idle object hibernates was not stated on the page read.

## Design

One recommendation per decision. Rejected options follow each.

### 1. Topology

**Stage 1: the desk dials out to the existing relay.** The desk opens one outbound TLS WebSocket to the relay as `lead` of a private "room" whose id and key are derived from the remote key. A remote client dials the same id as `guest`. The two prove the key to each other and talk over a lane encrypted with it. This is what a private room does today, with a different payload. The desk never listens on anything but loopback.

Derive with new domain strings so a remote key can never work as a room code or the reverse: id = SHA-256(`selecta/remote/id/v1` ‖ key), encryption key = SHA-256(`selecta/remote/key/v1` ‖ key). Write the key as `SR-XXXX-XXXX-XXXX-XXXX-XXXX` (the room alphabet, 100 bits) so it is recognisable and the room join box refuses it.

The lane passes its own fixed `Build` (a remote protocol version, starting at 1) to `link::authenticate` instead of the room version. The room version moves with most releases (`version.rs:8-24`) and would otherwise refuse a computer one release behind.

Cost: the idle lead socket hibernates. The lead keeps itself alive with the relay's text `ping`, as the room door already does (`edge.rs:462-475`), which does not run the room object. A connected client that sends requests keeps the object awake for as long as it keeps sending. For scale: one room object awake for an hour is 460.8 GB-s (`docs/Rooms.md:156`), so a client that polls round the clock for a month uses about 330,000 GB-s of the 400,000 GB-s the paid plan includes, and about $12.50 per million GB-s beyond that. A client should long-poll `/events` rather than poll `/state`. Measure this in stage 1. (inferred from `docs/Rooms.md` prices and Cloudflare's hibernation page)

**Stages 2 and 3: a separate small bridge Worker.** Clients that speak only HTTPS (a hosted MCP host, any MCP client by URL) need something that accepts their request and hands it to a desk that dialled out. That server reads the traffic, so it is a new Worker, not a route on the relay.

Rejected:
- **An inbound port, UPnP or port forwarding.** It fails on hotel and venue networks and opens the PC to the internet.
- **A generic tunnel (cloudflared, ngrok, Tailscale Funnel) in front of the loopback API as the product answer.** It puts a bearer-token-in-URL API on the internet and asks every user to install a third-party tool.
- **Selecta cloud (Convex) as bridge.** Convex is a database with functions, not a socket relay. The Rust desktop has no Convex client, so commands would be polled. It would also tie desk control to a separate repository.
- **A third-party MCP host as bridge.** It holds no idle connection, and a core feature would depend on it. It is a client of this design, not the middle.
- **Peer-to-peer WebRTC.** New dependency, NAT traversal and a TURN server for a few messages a second.
- **A new relay route for stage 1.** It needs a production deploy and buys nothing the relay does not already do blind.

**The best rejected alternative, argued in full: skip stage 1 and build only the bridge.** One HTTPS address serves every client at once, in any language: an MCP host, curl, and the other build's stdio MCP pointed at a URL instead of loopback. Stage 1 serves no client that connects by URL and needs our Rust lane code on the remote machine. The case against: the bridge needs a production deploy before anything works, and it ends the property the relay has today. A bridge can read every command and reply and can issue its own, for every desk connected to it. Every desk that connects has to trust whoever runs it. Stage 1 costs no deploy, keeps that property, and its desk-side work (a caller on `agent_route`, the remote switch, Stop, the badge) is what the bridge reuses. So the order stands: stage 1 first, bridge second.

### 2. Wire format: the local API, unchanged, inside the lane

Each frame is one JSON object.

- Client to desk: `{"id": 17, "method": "GET", "path": "state", "body": null}`
- Desk to client: `{"id": 17, "status": 200, "body": {...}}`
- Desk to client, unasked: `{"bye": "stopped" | "expired" | "closing"}`

`path` and `body` are exactly what the local HTTP API takes, so the desk hands them to `agent_route` and every endpoint, current and future, works remotely without a second API. `id` only matches answers to requests. Requests run concurrently on the desk, at most 8 at once (the local connection limit), because `/events` and `/wait` hold a request open for up to 60 s.

A lost reply is handled the way the local API already says: "Check state before retrying a timed-out request" (`docs/Agent-control.md:117-118`). The lane cannot be replayed or reordered (`link.rs:107-113`), and each connection starts a fresh sequence, so there is no retry cache.

Keepalive: each end sends the WebSocket text `ping` to the relay every 20 s and expects `pong`. When either end closes, the relay closes the other (`Rooms/worker.mjs:420-425`).

Rejected: a separate remote protocol or a second set of handlers; a cache of the last 256 request ids with stored replies; encrypted ping frames (each one wakes the room object).

### 3. Identity and authorisation

Three layers, built in order. In all three the desk applies its own level, expiry and Stop to every request, whatever the middle accepted.

**Stage 1: the remote key.** Possession of the key is the authorisation, like a room code, and like "Copy agent address" locally. The grant lives on the desk: level and expiry. The key is created on the desk, shown only by **Copy remote key**, sealed with DPAPI on disk, and replaced on Stop or expiry. One remote client at a time: while one is connected a second is refused, and the desk logs that it tried. On the remote machine the key is read from the environment variable `SELECTA_REMOTE_KEY` or a file, never from a command-line argument, which other processes and shell history can see.

**Stage 2: a hosted key, held by the MCP host.** The desk creates a second, separate secret, the **hosted key**, when you turn on **Hosted access** (its own Off, Watch, Play and expiry). The desk dials the bridge with SHA-256 of that key as its address. A client calls the bridge over HTTPS with the key as a bearer token. The bridge hashes the token to find the desk's socket and forwards the request. The bridge stores nothing: no accounts, no tokens, no database. OAuth in this stage is the MCP host's: you sign in to it, and it attaches the Selecta credential. A remote key and a hosted key are never interchangeable, so turning on hosted access never weakens the end-to-end lane.

**Stage 3: Selecta's own OAuth.** Build it only when a client that is not such a host must connect by URL, or when other people should use this. It adds an authorisation server to the bridge:

- **The human signs in** in a browser at the bridge's `/authorize`, which hands the login to an identity provider and then shows a consent page: which linked desk, which level, for how long. `workers-oauth-provider` is the base. Follow the 2026-07-28 MCP authorisation revision: client ID metadata documents first, registration only as a fallback, `iss` in authorisation responses, audience check on every token.
- **Grants are per desk and scoped.** Scopes `desk:watch` and `desk:play`. Access tokens last 10 minutes. Refresh tokens expire after 24 hours idle and 7 days in any case. Set both explicitly rather than relying on library defaults.
- **Linking a desk.** In the desk, **Link this desk** opens the system browser at the bridge with the desk's public device key, a timestamp and a signature over both (the existing Ed25519 key with a new domain string, `identity.rs:10`). The page asks you to sign in and to confirm a 6-digit code also shown in the desk. The bridge then stores "this key belongs to this account". The desk stores no cloud token: it authenticates its outbound socket by signing a fresh challenge.
- **Consent on the desk.** A standing rule set in advance, **Allow my account without asking, up to: Off / Watch / Play**, default Off. Without it, the first grant shows a title-bar notice, never a dialog (the room "asks to play" notice is the precedent, `docs/Rooms.md:85`).

Rejected:
- **OAuth before anything else.** It needs a deploy, an identity provider and a consent page before anything works, and none of it makes the lane safer than the key does.
- **Putting any of this inside the room relay Worker.** The relay's value is that it stores no identity and cannot read rooms.
- **Signing the desk in with OAuth and storing a cloud token on it.** A signature from the device key does the same job with nothing to steal or refresh.
- **Reusing the pasted Selecta member key as identity.** It is a read-only data key held in memory, not a login.

### 4. MCP shape

One tool table, wherever the other build puts it, served three ways.

1. **Local stdio MCP over SSH** (works today's way, no new code). The stdio MCP runs on the desk's PC and the remote machine starts it over SSH. Authenticated by the SSH key. Only for machines that already have SSH to the desk.
2. **Local stdio MCP on the remote machine, talking down the lane** (stage 1). The same server, with a second transport selected by `SELECTA_REMOTE_KEY`. This is cheap only if that server is Rust in this workspace, so it can link the `room` crate. If it is a script in another language, stage 1 instead ships one small Rust program that re-serves the local API on loopback on the remote machine and forwards it down the lane, so every existing client works against it unchanged. Decide when the other build lands. Several desks means several keys and several server entries, one per desk.
3. **Remote MCP at the bridge** (stages 2 and 3). The bridge holds no Selecta logic. If the tool table lives in the desk (Rust), `/mcp` requests are passed to the desk and answered there. If it lives in a JavaScript module, the bridge imports that module and sends the resulting API calls to the desk. Either way there is one table. The bridge answers each request on its own, with no session, which is what the 2026-07-28 revision expects. Whether it must also answer the older initialisation handshake depends on what the MCP host's client sends: check before building.

An **MCP host** is a client of shape 3, with a stored key in stage 2 and OAuth discovery in stage 3. Its own approval settings choose which tools pause.

Rejected: writing tools separately for each shape; a hosted MCP as the first step.

### 5. Threat model

| Threat | What limits it |
| --- | --- |
| **Stolen remote key** (clipboard, chat log, the agent's config or environment on the remote machine) | Level set on the desk; expiry; Stop replaces the key. While the real client is connected the thief is refused and the attempt is logged. While it is not, the thief connects, and the only signs are the title-bar badge and the log, which nobody sees on an unattended desk. Expiry and level are the real limits. |
| **A leaked key later** | The lane key is fixed for the life of the remote key, so a recording of old traffic can be decrypted by whoever later obtains that key. Only the relay operator can record it. Rooms have the same property. |
| **Stolen hosted key or OAuth token** | Hosted level and expiry on the desk; Stop. In stage 3, access tokens last 10 minutes and are bound to one desk by the audience check. |
| **Prompt-injected agent.** Text written by other people reaches the agent: track titles and artists from file tags, names in a shared library, DJ names, room names, VRDex text. Selecta has no room chat, only six fixed reactions (`docs/Rooms.md:81`). | What the API cannot do, not the agent's judgement. No file paths leave the desk. A private track cannot be shared by an agent. Rate limit. Every remote change flashes on the desk and is logged. Tool descriptions say that names and titles are data from other people. An injected agent at Play can still stop the music. |
| **Room codes** | A room code is a DJ invitation. An agent that starts a room must read the code, so the code enters the agent's context and its provider's logs, and in stages 2 and 3 passes through the bridge and the MCP host. Treat a code an agent has read as shared with those parties. |
| **Replay or reordering** | Stage 1: the lane binds every frame to a fresh 32-byte challenge, a direction and a sequence number (`link.rs:107-113`). Stages 2 and 3: TLS. |
| **Compromised relay** (stage 1) | It sees addresses, timing and sizes. It never has the key, so it cannot read, forge or alter a command. It can drop or delay. |
| **Compromised bridge** (stages 2 and 3) | It can read state and issue commands on any desk that currently has hosted access on, at that desk's hosted level, until that desk's expiry. It sees track titles, library searches and any room code read back. It cannot touch a desk whose hosted access is Off, or use a remote key. |
| **The MCP host** (stages 2 and 3) | A third party that sees every tool call and result and holds the credential. Any assistant connected to that account can call the tools unless a tool pauses for approval. |
| **Someone at an unlocked desk** | Out of scope. They have the mouse. |

**Is end-to-end protection cheap enough to stop the middle forging commands?** For stage 1, yes, and it is free: the lane's authenticated encryption under a key the relay never sees is that guarantee, using code that already ships. For standard MCP clients, no: they cannot sign or seal a tool call, so whatever terminates MCP must be trusted.  So there are two tiers. Use the remote key when the middle must not be trusted. Use the bridge for convenience, at a lower level if you want.

### 6. What a remote session may do

The goal is that everything in the application can be driven by an agent. So remote sessions lose only what the remote case itself requires.

Always refused for a remote caller, because a remote agent must not be able to widen or keep its own access, or leave the desk unreachable:

- Agent access settings: local and remote level, expiry, keys, hosted access, linking.
- Quitting or updating the app.
- `/click`. It presses any button that opts in, including the buttons for the two lines above.

Everything else follows the local rules at the same level, whatever the other build makes them. If remote should ever be narrower than local, it is one flag per command in the same table that holds the local allowlist (`agent.rs:1289`), not a second list.

Other limits, applied on the desk:

- **Rate**: 10 requests a second (local is 50), 64 actions per `/do` and 64 KiB per frame as now.
- **Expiry**: 12 hours after it was turned on, or 7 days. At expiry the lane closes and the key is replaced.
- **Survives a restart** until expiry or Stop, unlike local access, which starts Off. An unattended desk that restarts and cannot be reached is the failure this feature exists to prevent. If the other build's start-up grant can carry this, use that mechanism instead of a second one.
- **Human input always wins**, as today: agents never lock a control.

### 7. What you see on the desk

Under **Audio outputs → OBS → Agent control**, one more row:

- **Remote access**: Off · Watch · Play. **Ends in**: 12 h · 7 days. **Copy remote key**.
- Status line: **No remote agent** or **Remote agent connected · 14 min · 212 actions**.

In the title bar, whenever a remote client is connected: **Remote agent · Stop**. **Stop** ends all agent write access in one press: remote goes Off with a new key, local drops to Watch with a new address (the existing behaviour at `agent.rs:1618-1623`).

**Audit log.** Remote requests go through the existing request log with a `remote` prefix: time, method, endpoint, result (`agent.rs:1472-1479`). Added lines: lane opened, lane closed and why, refused second client, expiry, Stop. The desk cannot see the client's address through the relay, and the log says so rather than guess. The event ring must also record while only remote access is on (today it records only while the local level is not Off).

### 8. Starting Selecta, and cloud rooms

Remote use has two halves. Starting the room: yes, once the other build's room commands exist, a remote agent starts it. Loading up the app: no. A closed Selecta dials nothing. The computer must have Selecta running, which means leaving it open, or starting it at Windows sign-in with remote access already on (the restart rule in section 6 covers that). A Selecta with no window is not proposed here.

Cloud rooms, as the sibling proposal defines them, are saved rooms led by the first DJ to arrive. Remote control does not depend on them and they do not replace it: someone's desk still leads. If a hosted always-on peer is ever built, it should speak the section 2 format so agents drive it the same way. Nothing else here assumes it.

## Staged plan

Each stage ships on its own.

### Stage 1: remote key over the relay. Size M (L if a separate client program is needed)

- **Starts after** the other build lands. Its command names, the MCP server's language and the start-up grant decide the details.
- **Files**
  - `room/src/remote.rs` (new): key codec and the two derivations; `serve(key)` for the desk (lead plus peer sockets) and `dial(key)` for the client. Reuse `stage/edge.rs` `tls` and `link.rs` `authenticate`. The door loop in `edge.rs:407-520` is tied to room types, so this needs either that loop made generic over what a lane is handed to, or about 80 lines of its own.
  - `src-tauri/src/desk/agent.rs`: `agent_route` takes a caller (`level`, `remote`, a stop flag) instead of the HTTP `Shared` and the global level (`agent.rs:1655-1666`); the three remote refusals; Stop covering both; the event ring on for remote.
  - `src-tauri/src/desk/agent/remote.rs` (new): remote state (level, key, expiry, connected client), DPAPI-sealed `remote.key`, the lane thread with up to 8 requests in flight, the rate bucket.
  - `src/agent-control.tsx`: the Remote row. Title bar: the badge and Stop (the component that shows room notices; not located).
  - The client: the other build's stdio MCP with a lane transport, or the small forwarding program (section 4). It must be in the installer, because the remote PC needs it.
  - `docs/Agent-control.md`: a "From another computer" section. `docs/Privacy.md`: what the relay sees.
- **Verified by**
  - Unit: key round trip; a remote key is refused as a room code and a room code as a remote key; each remote refusal returns 403 for a remote caller and its current result for a local one; a client on a different app version connects.
  - Integration against a local relay (`wrangler dev` plus `SELECTA_ROOMS_LOCAL`): `GET state` round trip; wrong key fails the handshake; expired key refused; second client refused and logged; a 30 s `/events` wait does not block a `/state` sent after it; Stop closes the lane within 1 s and the old key no longer connects; the desk redials after the relay's 30-minute idle close.
  - Live rehearsal, two PCs on different networks, through the production relay: start a room on one desk from the other PC, read the code, join with it. Record round-trip time for `GET state`: target under 300 ms at the 95th percentile. Confirm the relay needed no deploy, and read the room object's billed duration for the session.
- **Needs no** deploy, account, paid service or credential. It does need a Selecta release installed on both PCs.

### Stage 2: hosted bridge. Size M, plus a production deploy

- **Files**: `Remote/worker.mjs` and `Remote/wrangler.jsonc` (new Worker: one Durable Object per desk holding its outbound socket, a bearer check by hash, `/mcp`); `src-tauri/src/desk/agent/remote.rs` (hosted access: its own level, key, expiry, socket); `src/agent-control.tsx` (the Hosted row); `docs/Privacy.md` (the bridge and the MCP host see commands, titles and room codes).
- **Needs the owner**: the deploy and a hostname; linking the hosted key in the MCP host; the approval policy.
- **Verified by**: against a local Worker, a call with the wrong key gets 401 and reaches no desk; a desk with hosted access Off is unreachable; Stop ends the next call; a remote key is refused as a hosted key. Live: a hosted agent reads `/state` and starts a room through the MCP host.
- **Before starting**: confirm which MCP revision the host's client speaks and read the 2026-07-28 Streamable HTTP page.

### Stage 3: Selecta's own OAuth. Size L. Only if needed

- **Files**: the bridge gains `workers-oauth-provider`, a KV namespace, `/authorize` with upstream login and a consent page, and desk linking; `identity.rs` gains a second domain string; the desk gains Link this desk and the standing rule; the MCP host switches to OAuth discovery.
- **Verified by**: the MCP authorisation flow against a local Worker using the official MCP inspector; a token for desk A refused on desk B; a 10-minute token refused at 11 minutes; revocation ends the next call; a desk with the standing rule Off stays closed.
- **Before starting**: read the 2026-07-28 sub-pages on client registration, discovery and security considerations, and confirm the library's token lifetime settings.

### Later

Pin the first client's public key to a remote key, so the key alone is useless. A hold-off that refuses an agent change to a control a human touched in the last 2 s, for local and remote alike, if agents fighting the DJ turns out to be a real problem. A Linux build of the stage 1 client if a Linux agent should use the end-to-end lane.

## Risks

- **The other build changes the ground.** Command names, the stdio MCP's language and the start-up grant are being written now. They decide stage 1's size, whether section 6 needs more refusals, and where the tool table lives.
- **Stage 1 serves only an agent on another Windows PC.** If that case does not matter, stage 1 is the wrong first step.
- **A forgotten grant.** A 7-day Play grant on an unattended desk is real exposure if the key leaks, and nobody is there to see the badge.
- **An agent mid-set.** A remote agent that misreads state can pull a fader down at Play. Stop limits it, nothing prevents it. Use Watch unless there is a reason for Play.
- **Relay cost.** A client that polls keeps the room object awake. Small, but it is the one way stage 1 can cost money. Measure it.
- **The bridge widens what a server breach can do**, as stated in the threat model.
- **Third-party drift.** The MCP specification changed its handshake and its registration rules in 2026, and hosted MCP hosts change without notice.

## Defaults chosen (change any of them)

12-hour default expiry with 7 days as the only other choice; remote access survives a restart; one remote client at a time; 10 requests a second; Stop ends local write access too; the `SR-` prefix; a separate Worker for the bridge; a hosted key separate from the remote key; 10-minute access tokens in stage 3.
