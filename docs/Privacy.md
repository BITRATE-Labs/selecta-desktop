# Privacy

Selecta has no accounts and sends nothing about you by default. This page lists what leaves your computer and when.

## What stays on your computer

- Your library: folders, playlists, cues, tags and settings.
- Your music files. Selecta reads them where they are and never uploads them on its own.
- Recordings and replays.
- Logs and crash reports.

All of this lives in the **Data** folder: `%LOCALAPPDATA%\Selecta\Data` for the installed copy, or **Data** beside `Selecta.exe` for a portable copy. [Installation](Installation.md#which-copy-am-i-using) has the details.

## Rooms

A B2B room connects every computer through a relay on Cloudflare at `selecta-rooms.basicbit.net`.

**Private rooms** (the default) are encrypted with a key that comes from the room code. The relay and its operator can see connection addresses, timing and how much data moves. They can't read the music, track titles, names or deck moves. Everyone in the room hears what you play and can record it. That includes the decoded audio of any track you load or preview in the room.

**Public rooms** are different. When an owner lists a room, the room name, the owner's DJ name and the listener count are public, along with when it started and its app version. The listing also publishes a listener key so anyone can join. Anyone who reads the list can use that key, including the relay operator. With it they could read what the room sends to listeners: deck moves, names, track titles and audio. Don't list a room you want to keep private.

[B2B rooms](Rooms.md#what-goes-through-the-service) explains the relay in more detail.

## Update checks

Selecta checks for updates on GitHub, at the project's [releases page](https://github.com/BITRATE-Labs/selecta-desktop/releases). GitHub sees your network address when it does. You can turn automatic checks off in **Help → Version and updates**.

## Usage reporting

Off by default. It only sends anything if you turn it on in **Help → Usage analytics** and enter a token for a PostHog project you own. The events then go to your project, not to us. They cover opening the app, creating or joining a room, saving a recording and opening a review, with a new random ID each launch. They never include music, file paths, room codes, notes or DJ names.

## Problem reports

Nothing is uploaded. **Help → Diagnostics → Review report** builds a report with recent log lines. You read it, save it, and send the file yourself to whoever is helping you.

## Optional services

Some library features talk to a service only when you use them, for example a Selecta online playlists address you enter yourself or a VRDex lookup. Those services see the requests you make to them.
