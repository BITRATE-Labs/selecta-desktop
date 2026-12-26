# Privacy

You can use Selecta without an account. This page lists what leaves your computer and when.

## What stays on your computer

- Your library: folders, playlists, cues, tags and settings.
- Your music files. Selecta reads them where they are and never uploads them on its own.
- Recordings and replays.
- Logs and crash reports.
- A fingerprint of each track's sound, so your cues can follow a file when its tags change.

All of this lives in the **Data** folder: `%LOCALAPPDATA%\Selecta\Data` for the installed copy, or **Data** beside `Selecta.exe` for a portable copy. [Installation](Installation.md#which-copy-am-i-using) has the details.

## Rooms

A B2B room connects every computer through a relay on Cloudflare at `selecta-rooms.basicbit.net`.

**Private rooms** (the default) are encrypted with a key that comes from the room code. The relay and its operator can see connection addresses, timing and how much data moves. They can't read the music, track titles, names or deck moves. Everyone in the room hears what you play and can record it. That includes the decoded audio of any track you load or preview in the room.

**Public rooms** are different. When an owner lists a room, the room name, the owner's DJ name and the listener count are public, along with when it started and its app version. The listing also publishes a listener key so anyone can join. Anyone who reads the list can use that key, including the relay operator. With it they could read what the room sends to listeners: deck moves, names, track titles and audio. Don't list a room you want to keep private.

[B2B rooms](Rooms.md#what-goes-through-the-service) explains the relay in more detail.

## Voice chat

Voice chat in a room is separate from the music and off until you join it. Your voice goes straight from your computer to each DJ in the call, encrypted, and never through the relay. That means **those DJs can see your network address**. To find that address, Selecta asks a free Cloudflare server (`stun.cloudflare.com`) when a call starts. It sees your network address and no sound.

Selecta opens your microphone only when you press something. **Just listen** never opens it, and closes it if you choose that during a call. Nothing records voice chat, and it never reaches your recordings, OBS feed or listeners. A desktop capture in OBS, or an app capture of Selecta, can pick it up from your headphones' Windows device, and Selecta warns you when it sees one. While you are in a call with push to talk, Selecta for Windows checks whether your one chosen key is down, also in other windows if you allow it. It reads no other key and stores none.

## Your own computers

**Settings → Library → My computers** links two computers you own. Nothing is shared until you type a one-time code and choose **Allow** on the computer with the music. After that, the other computer can read track titles, artists, keys, tempos and lengths, and copy original files with their cues and grids, whenever Selecta's window is open on the first one. It never receives file paths or anything marked private, only how many private tracks were left out.

The link uses the same relay as rooms and is encrypted between the two computers with a secret only they hold. The relay and its operator can see connection addresses, timing and how much data moves, not names, titles or music. While a computer is paired, Selecta's window keeps a connection to the relay open on the one with the music. The tray icon alone doesn't connect.

Windows protects the saved secret for your account. The other computer keeps the last list, unencrypted, in its Data folder so you can browse offline. **Remove** on the computer with the music deletes its secret and closes the link at once. Remove it on the other computer too to delete the saved list. Files that were already copied stay there.

## Beatport sign-in

Signing in is optional. Beatport’s own page opens in a separate window and your username and password go from that page to Beatport. Selecta doesn’t read or save them. It sees the address of each page the window opens, not what’s on the page. The last address carries a one-use code, which Selecta trades for access to your account.

The window can’t use any of Selecta’s functions. Its cookies are kept apart from the app and your browser, and deleted when it closes. If Selecta stops during a sign-in, they’re deleted the next time it starts. **Stay signed in on this computer** saves a Beatport key that Windows protects for your account. Leave it off and the key is gone when you quit. **Disconnect** deletes it at once.

Selecta’s log notes which Beatport pages the window went through: the site, the page and the names of its settings. It never notes their values, apart from Beatport’s standard error names such as “access_denied”.

## Update checks

Selecta checks for updates on GitHub, at the project's [releases page](https://github.com/BITRATE-Labs/selecta-desktop/releases). GitHub sees your network address when it does. You can turn automatic checks off in **Help → Version and updates**.

## Usage reporting

Usage reporting is off by default. Choose **Help → Usage analytics** in the DJ app or **Usage privacy** on the radio and download pages. The two destinations have independent switches.

**Share usage with Selecta** appears only in builds configured for it. PostHog receives the app version, platform, page type, a random session ID and events for opening the app, playback, room joins and download clicks. It also reports click totals by area of the desk and categories of playback and room failures. For Play, Cue, Smart Snap and Align it receives totals by layout, pointer type and button size, including estimated misses and repeats. Pointer coordinates stay on your device. Reports exclude music, titles, file paths, room codes, URLs and raw errors. PostHog sees your network address. Selecta requests no location lookup.

A random ID identifies returning guests in this browser or desktop profile. If you opt in while signed in, Selecta uses a separate account ID to link activity across devices where you opted in. Guest activity stays separate. **Include my DJ name** is optional. Matching names never merge profiles.

Turn sharing off to clear the saved choice and guest ID and stop future reports. This does not erase reports already received. For deletion, contact the Selecta operator privately with the reporting ID shown in Usage analytics before turning sharing off. Never send an invite, password or project token.

**Your own PostHog project** on Windows uses a token you supply and a fresh random ID each launch. Events cover opening the app, creating or joining a room, saving a recording and opening a review. Selecta does not receive those reports. Your existing project settings do not enable sharing with Selecta.

## Problem reports

Nothing is uploaded. **Help → Diagnostics → Review report** builds a report with recent log lines. You read it, save it, and send the file yourself to whoever is helping you.

## Optional services

Some library features talk to a service only when you use them, for example a Selecta online playlists address you enter yourself or a VRDex lookup. Those services see the requests you make to them.
