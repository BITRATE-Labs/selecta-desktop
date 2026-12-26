# Selecta Friends

Friends is optional. Guests can still play and join rooms. The profile menu shows Friends only in builds made with `VITE_SELECTA_FRIENDS=true`. Leave this unset until the service works on both desktop and web.

## Configure the service

1. In Clerk, enable the desired Google and Discord connections and create a **public OAuth client** with the [device authorization grant](https://clerk.com/docs/guides/configure/auth-strategies/oauth/device-authorization-grant) and `openid` scope. Verify that the [OAuth endpoints](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth) return a stable `sub` from userinfo. The app never needs a client secret.
2. From this folder, copy `wrangler.example.jsonc` to a local configuration. Set the Clerk Frontend API origin without a trailing slash, public client ID and exact HTTPS `verification_uri` from the device authorization response. The desktop opens only the fixed /verify route, which redirects there. Do not use a verification URL containing a user code.
3. Provision a dedicated D1 database, fill in its ID and apply `schema.sql` once with `wrangler d1 execute selecta-friends --remote --file schema.sql`. Use a unique [rate limit namespace](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) for this service. Keep request bodies, authorization headers, codes and token responses out of logs.
4. Deploy the Worker on `friends.selecta.basicbit.net` with the completed config. Only the production web origin and Windows Tauri origins may call the API. Ensure both clients allow this server in connect-src.
5. Before release, use two test accounts on desktop and web. Verify device approval, cancellation, handle creation, request and acceptance, availability from each side, listener invite redemption and revocation, blocking and sign-out. Check sign-in again with the same provider to confirm that contacts persist.

## Access and retention

A permanent handle identifies the profile. A display name can change. Clerk subjects stay on the server. A separate random analytics ID is returned only to the signed-in account. The client keeps a 12-hour Selecta session in memory. Closing the app or refreshing requires signing in again. Sign-out clears local identity immediately. If the service is offline, the session hash expires on the server.

Availability is opt-in and expires after 70 seconds without an update. A friend can send a single-use listener invitation that expires after ten minutes. Removing or blocking a friend cancels outstanding invitations. Expired invitations and session rows are removed on the next successful login. A listener code already redeemed remains usable under the room's own rules.

Friendship gives no deck control or library permissions. Copy DJ link still copies a bearer invite for manual sharing. Saved device permissions remain separate. Account profiles and contact records persist in D1. No account deletion workflow is included yet.

## Local checks

With Node 24, run `node --test Friends/*.test.mjs` from the repository root. The tests exercise SQLite, mocked provider responses, session changes and invite controls. They do not contact Clerk, Cloudflare or a live room.
