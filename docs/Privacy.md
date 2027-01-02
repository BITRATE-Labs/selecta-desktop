# Privacy

You can use Selecta without an account. This page lists what leaves your computer and when.

## What stays on your computer

- Your library includes folders, playlists, cues, tags and settings. You can send selected details through the features below.
- Your music files. Selecta reads them where they are. Sharing and sync can send copies. When you ask the assistant to listen to a track, it sends short excerpts to OpenAI.
- Recordings and replays. You can send a selected stereo mix to your own SoundCloud account as described below.
- History. This profile keeps dated sessions, loaded track IDs, recording names and confirmed set lists. A WAV-only recording can have a separate local file with track IDs, deck numbers, times and bar counts. In a browser, recordings and session history use site storage. Clearing site data removes them.
- Logs and crash reports.
- Sound fingerprints help your cues follow a file when its tags change and identify copies of the same recording. If you link your own computers, Selecta shares an exact sound identifier with them to find matching files.

All of this lives in the **Data** folder: `%LOCALAPPDATA%\Selecta\Data` for the installed copy, or **Data** beside `Selecta.exe` for a portable copy. [Installation](Installation.md#which-copy-am-i-using) has the details.

## Assistant on Windows

Invited members can allow the DJ assistant when signing in. The desk checks access with Selecta. Opening the chat does not ask the model a question.

When you send a message, Selecta sends your question, recent conversation, deck status, selected settings and relevant library results to OpenAI. Results can include track and artist names, playlist names and timing information. If you ask about people or cloud files, results can also include display names, friendship status, access settings and Vault filenames. The desk resolves Selecta friend links locally and sends the model a placeholder for each link. The desk leaves out private tracks, borrowed audio and file paths when it prepares results. Keep private information out of your own messages.

Turning on **Live** lets Ask request track suggestions even while the panel is closed. It can send OpenAI your set direction, recent desk changes, playback positions, timestamps for passages heard on master and a shortlist with track names, mix points and counts of previous plays together. Live sends no audio. Stop Live to end these requests. The live queue and playback summary stay in memory for this session.

When you ask for a set, the desk can check recent sessions and a temporary, read-only copy of a linked Rekordbox library. It keeps the load lists and dates local. The model can see how many days you loaded a suggested track and whether you loaded it near a theme track or saved it in a matching playlist.

Ask sends audio only when you ask it to listen to a track or review it by ear. It then sends up to two groups of four excerpts to OpenAI, each up to 12 seconds, without asking again. To check the track and time ranges first, turn off **Let Ask listen without confirming** in **Settings > Privacy**. That choice is saved for your account on this device. **Off** in the same place stops Ask from sending audio at all. Every other request uses the saved beatgrid and markers. The assistant cannot open your microphone.

The desk keeps the last 80 exchanges and your feedback in this profile for your signed-in account. **Clear chat** removes them here. Signing out hides the conversation until you sign back in. **Copy eval** puts a single exchange, its track IDs and its feedback on your clipboard. The service records the time, account and sign-in key identifier for each model request to enforce usage limits. Its usage log contains no chat text or audio.

See [Using the assistant](Assistant.md) for controls and examples.

## Your webcam

Selecta opens a camera only after you click **Webcam**, **Turn on**, **Go live** or a camera in **Visuals**, or at start if you ticked **Turn on when Selecta starts, if Program shows it**. That choice is off until you make it. An agent can't turn the camera on, choose one or send a webcam layer live. **Camera on · Turn off** stays in view while it is on, and reads **Camera live** once Program shows it. Turning it off stops the camera itself. Selecta never opens the microphone for this.

- Pictures stay in memory on this computer. Selecta doesn't save them, log them or send them to a room.
- Before **Take**, only Selecta's own window has the picture. While Program has a webcam layer, the Stage page shows it, and any program on this computer that has the private Stage address can read it.
- While Selecta sends to **Spout**, any program on this computer can receive the finished picture, with your webcam in it once Program has a webcam layer. Spout has no password.
- What OBS streams or records contains the picture like everything else in the scene.
- Orbit's **Selecta window** shows your whole window on the laptop, Preview and your webcam in it included.
- Selecta remembers which camera you used last, by an ID that means nothing outside this app, and the start choice. A saved or exported layout holds neither the ID nor the camera's name.

## Direct streaming

**Visuals → Stream** saves named profiles, server addresses and stream keys on this computer. Windows encrypts each profile for your sign-in. Choose **Remove** and confirm **Remove profile** to delete a saved profile and its keys. Keys and addresses are never logged, sent to a room, included in usage reports or shown to an agent.

When you confirm **Go live**, Selecta sends the master mix and live picture to each service in the profile, including any webcam, titles or window capture in that picture. Each service receives your network address. RTMPS encrypts your key and media on the way. VRCDN and any `rtmp://` address receive them without encryption. **Stop** ends every connection. OBS or another app receiving Spout can continue to stream or record independently.

## Rooms

A B2B room connects every computer through a relay on Cloudflare at `selecta-rooms.basicbit.net`.

DJs in a room, including those who join later, can see when it started and the latest 99 joins and departures, including display names when supplied. This history is kept in memory for the life of the room. Listeners do not receive the history.

When a host turns on **Offer my theme to guests**, the room receives the current light or dark palette, deck colors and vocal bar color. The host’s logo stays on their device. Each guest previews and selects colors locally.

When you ask to play as a listener, your app sends the room a handle: a code made from a key on your computer and one from the room’s owner. That owner’s rooms recognize your app by it, so that **Never** and the wait between requests work. Other owners get a different handle and can’t compare them. The computer that keeps time for the room sees it too. With **Never**, the owner’s computer keeps the handle, your name and the date until the owner chooses **Undo**.

**Private rooms** (the default) are encrypted with a key that comes from the room code. The relay and its operator can see connection addresses, timing and how much data moves. They can't read the music, track titles, names or deck moves. Everyone in the room hears what you play and can record it. That includes the decoded audio of any track you load or preview in the room.

**Public rooms** are different. When an owner lists a room, the room name, the owner's DJ name and the listener count are public, along with when it started and its app version. The listing also publishes a listener key so anyone can join. Anyone who reads the list can use that key, including the relay operator. With it they could read what the room sends to listeners: deck moves, names, track titles and audio. Don't list a room you want to keep private.

Library locks are separate from the room’s visibility. Watched music folders and new browser selections start private. One-time desktop imports and linked collections can be shared unless you lock them. An individual lock covers known copies of that exact audio. A playlist lock covers its tracks and their exact copies even in other playlists while they remain members. Lookalike titles alone do not count. **Unlock this version** is an explicit exception for an inherited file. It does not unlock the original.

Room previews are on by default and skip locked tracks. **Share once and load** lets everyone in the room hear and record that load. It leaves the track locked. A later lock cannot take back audio already shared. Pairing your own computers has [separate sharing rules](#your-own-computers).

[B2B rooms](Rooms.md#what-goes-through-the-service) explains the relay in more detail.

## Discord activity

While Selecta is open on Windows, Discord on the same computer shows **Selecta** as your activity. When you play in a listed public room, it adds the room's name and a Join button that opens the public listener in a browser. Discord shows that button to other people, not on your own profile. A private room stays unnamed. With **On + track** it also shows the track you play, alone and in any room, except private tracks, hidden titles and another DJ's tracks. **Settings > Privacy** shows what Discord has accepted. Choose **Off** there to stop it. Discord controls who sees your activity.

**On + track** also shows the title and artist of a track you're playing through the master output. Selecta leaves out private tracks and hidden titles. When you stop playing, leave, make the room private or turn activity off, Selecta removes the room or track at once. People may already have seen it.

## Voice chat

Voice chat in a room is separate from the music and off until you join it. Your voice goes straight from your computer to each DJ in the call, encrypted, and never through the relay. That means **those DJs can see your network address**. To find that address, Selecta asks a free Cloudflare server (`stun.cloudflare.com`) when a call starts. It sees your network address and no sound.

Selecta opens your microphone only when you press something. **Just listen** never opens it, and closes it if you choose that during a call. Nothing records voice chat, and it never reaches your recordings, OBS feed or listeners. A desktop capture in OBS, or an app capture of Selecta, can pick it up from your headphones' Windows device, and Selecta warns you when it sees one. During push to talk, Selecta for Windows can watch a single supported key or mouse button in other windows if you allow it. When that key is down, it checks modifier keys so a shortcut like Ctrl+F8 cannot accidentally trigger plain F8. Letter keys, combinations and the audience mic shortcut work only with Selecta in front. The app saves your assignments locally and keeps no log of key presses.

## Your own computers

**Settings → Library → My computers** links two computers you own. Nothing is shared until you type the one-time code of one computer into the other and choose **Allow** on the first. When Selecta's window is open on both, each can browse the other's public tracks and copy them with their cues and grids. File paths stay on the computer that holds the music.

Your linked computers also sync track notes, markers you made or changed, and your playlists with their names, folders, order, privacy settings and row notes. **This includes private tracks.** Notes travel with file and sound identifiers and linked library row IDs. A playlist also includes track titles, artists, keys, tempos and lengths. A linked computer can copy a private recording in one of your own playlists. That copy stays private. Notes do not go to rooms, friends, agents or exported playlist files. Your play queue stays on this computer.

The link uses the same relay as rooms and is encrypted between the two computers with a secret only they hold. They agree it with the help of the code and never send it. The relay and its operator can see connection addresses, timing, how much data moves and the first two characters of a code, not names, titles or music. Three wrong codes end a code. While both windows are open, the computers check whether they can reach each other. Checks slow down when Selecta is idle and resume when you use it. The tray icon alone doesn't connect.

Windows protects the saved secret for your account. Each computer keeps the last list of the other, unencrypted, in its Data folder so you can browse offline. **Remove** on either computer stops all sharing at once and deletes the saved list there. The other computer deletes its list and secret when it next connects, and only then does the first delete its own secret. Both keep notes, markers, playlists and recordings already received.

A read-only browser visit is separate from Vault and from pairing computers. Once you approve the visit, a single encrypted connection can return search results and eligible files chosen in that browser. Private tracks and notes stay off the connection. A visit never syncs changes or keeps permission for another visit.

## Selecta for Windows

You can play music and join rooms without an account. If you choose to sign in, the website asks you to approve this computer. The app keeps a copy of the sign-in protected by your Windows account. This includes a portable copy: its folder doesn’t sign anyone in on another computer or Windows account. **Sign out** clears this computer’s access and asks the website to remove the sign-in. If that request fails, remove it under **Keys** on the website.

**Keep in my vault** lets you review the files before uploading. The app encrypts each file on your computer. The Selecta team manages the keys and can decrypt your uploads.

Sharing a playlist or folder doesn’t give other DJs access to the audio you upload this way. Selecta skips private tracks and checks each track’s lock again before uploading. To keep a private track in Vault, select it on its own and confirm the upload.

**Sync** can transfer music added to a linked playlist. It sends the playlist name, order and website track references. Local comments, cues, grids and folder names stay here. The app remembers which local playlists you chose for each account, including interrupted transfers. Signing out leaves any music and playlists already saved on this computer.

**Sync to Vault** can also follow a selection of playlists or your entire eligible library, including new additions and linked libraries. This requires your choice and confirmation. Selecta skips tracks that are private or inherit privacy from a folder or playlist. You can pause the queue and change what you follow. If you mark a track private while it uploads, Selecta stops and deletes what has arrived. If you do that after an interrupted upload of a large file, the parts already stored stay encrypted, appear in no list and are deleted after a day. Removing a local file leaves the Vault copy intact. Downloads start private on this computer.

**Check release** opens a review on the website. Starting an optional catalogue check sends the displayed artist, title and available recording details such as duration or ISRC for lookup. The search excludes file paths, audio, playlist memberships, cues and personal annotations. It can suggest corrections. Saving is a separate step.

Selecta account **Friends** uses the contacts on the website. Sending a friend request shares your profile with that person. Sharing a playlist shows the recipient the names and order of the tracks. Removing a friend leaves existing playlists shared until you remove access to each playlist. Account Friends do not join a room or receive a room invitation automatically.

While the desktop app is open and signed in to your account, it tells Selecta every two minutes that you are online and whether a deck plays. Only your friends see **Online** or **Playing**, and a room you show to friends. **Appear offline** in the **Friends** list hides all of it from them. The app still reports, and Selecta keeps the time of the last report.

Members can send you a friend request if they type your exact DJ name or have your friend link. When several DJs share a name, up to five are shown with their picture and profile text. There is no list of members to search. If you and another DJ in a room both have **Allow friend requests from DJs** on and each have a deck running for a minute, Selecta stores that the two of you played together, and when. You both see it in **Friends**. **Block** ends a friendship and hides later requests from that person.

**Vault access** lets friends play tracks from your Vault. It is on for all your friends until you turn it off: they can browse and play your open Vault tracks. Private tracks stay out. Turn it off with **Friends can play my tracks** in the **Friends** list, or for one friend in the menu beside their name. A choice you saved in an earlier version stays as it is. While access is on, Selecta sends the service the title, artist, length, tempo, key and store codes of your open Vault tracks, and which files in your Vault you have made private so that they are never offered. It doesn’t mention private files outside your Vault. To find a match, a friend’s app sends the titles, artists, lengths and store codes of playlist rows without a file. Their private rows stay out. Friends in **In their playlists** get a match or nothing, never your list. Playback uses a temporary file that Windows deletes when the track has loaded. In a room, a friend who loads your track sends its sound to everyone there, who can record it, and shows the title and artist from their own playlist.

**Share track** grants one signed-in recipient a download of the selected file. You can choose a friend, a DJ offering a room contact or someone whose Selecta friend link you have. Selecta verifies the account behind the contact. If the file needs uploading, you can see that before confirming. The recipient sees your display name and the track details, which may include the filename. They can save a private copy. To withdraw future access, use **Remove…** in the sharing window. Leaving a room or removing a friend does not cancel this permission. Copies already saved are outside your control.

## Browser Vault

In the browser desk, **Open Vault** asks for permission to read your Vault and optionally upload music. The site keeps your approval in an encrypted cookie that scripts cannot read. The cookie works for up to six hours and only with an identifier held in that tab’s memory. Selected tracks stay in memory. The desk forwards sign-in and Vault requests through its own site. The browser encrypts your selected upload before sending it to file storage. No other local file is included. Signing out asks Selecta to revoke this tab’s access. If the tab closes while offline, you can remove the browser sign-in on Selecta. Your room name and permissions are separate from this sign-in.

## SoundCloud

Signing in is optional. **Connect with SoundCloud** opens the system browser. The desktop app keeps the session in memory. The recording’s **SoundCloud** window reads your profile and upload list, including private uploads. The list stays in memory while the window is open.

**Link upload** saves the account and track identifiers against the recording in this profile. It sends no audio. **Unlink** removes the local association. **Disconnect and clear links** removes this profile’s SoundCloud set links and asks SoundCloud to revoke the app’s sign-in. Your recordings and SoundCloud tracks are unchanged.

**Upload privately** sends the title you confirm and a stereo WAV of the selected range straight to SoundCloud. Everything audible in that mix goes with it, including private tracks and live inputs. The app requests private sharing with downloads off. It leaves out paths, the replay, individual source files, track credits and notes. A successful upload is linked locally. Local agents cannot browse these uploads or initiate a transfer.

## Spotify tracks from Rekordbox

Rekordbox hides the title and artist of Spotify tracks. When your linked Rekordbox library has some, Selecta opens each track’s public page on open.spotify.com once to read them. Spotify sees the track and your IP address. It gets no account or library details. The names are saved in the **Data** folder.

## Beatport sign-in

Signing in is optional. Beatport’s own page opens in a separate window and your username and password go from that page to Beatport. Selecta doesn’t read or save them. It sees the address of each page the window opens, not what’s on the page. The last address carries a one-use code, which Selecta trades for access to your account.

The window can’t use any of Selecta’s functions. Its cookies are kept apart from the app and your browser, and deleted when it closes. If Selecta stops during a sign-in, they’re deleted the next time it starts. **Stay signed in** saves a Beatport key that Windows protects for your account. Leave it off and the key is gone when you quit. **Disconnect** deletes it at once.

Selecta’s log notes which Beatport pages the window went through: the site, the page and the names of its settings. It never notes their values, apart from Beatport’s standard error names such as “access_denied”.

## Update checks

Selecta checks for updates on GitHub, at the project's [releases page](https://github.com/BITRATE-Labs/selecta-desktop/releases). GitHub sees your network address when it does. It checks each time it opens, and later at most every 30 minutes. You can turn automatic checks off in **Help → About Selecta**.

## Usage reporting

**The DJ app for Windows shares usage with Selecta unless you turn it off.** The switch, **Share usage with Selecta**, is on the **Customize** page of the first setup and in **Settings → Privacy**. If you never saw it, Selecta shows it once. Nothing is sent before then, and if you turned sharing off it stays off. Only builds set up for reporting have the switch.

Reports go to PostHog, a statistics service, and carry your DJ name. While you are signed in to a Selecta account they also carry that account's reporting ID. Otherwise they carry a random ID made on this computer. PostHog sees your network address. Selecta requests no location lookup.

They contain:

- the app version, the platform and a random ID for each session
- when the app opened, the first track was ready and playback first started
- joining a room, whether it worked, and the kind of failure
- how long each layout was on screen, and click totals by area of the desk
- for Play, Cue, Smart Snap and Align: click totals by layout, pointer type and button size, with estimated misses and repeats
- playback and room faults by kind
- library totals for missing and corrected credits, mix labels, on-device checks and cover art, plus the version of the cleanup rules

They never contain track titles, artists, file names, folders, room codes, links, passwords, sign-in keys or the text of an error. Pointer positions stay on your computer.

Turn sharing off to stop reports at once and delete the random ID from this computer. Reports already received stay with PostHog. To have them deleted, copy the **Reporting ID** under the switch first and send it privately to the Selecta operator. Never send a room code, password or key with it.

**On the website** (the listening page, the download page and the DJ app in a browser) sharing is off until you turn it on under **Usage privacy** or **Help → Usage analytics**. There your DJ name is a separate choice, and signing in to another account turns sharing off again. The download page also reports which download you clicked.

**Your own PostHog project** on Windows uses a token you supply and a fresh random ID each launch. Events cover opening the app, creating or joining a room, saving a recording and opening a review. Selecta does not receive those reports. It is off until you set it up in **Help → Usage analytics**, separately from sharing with Selecta.

### Settings in usage reports

In the DJ app, **Share usage with Selecta** includes one list of changed setting names per visit. This applies after the Windows notice or when you turn on sharing in the browser DJ app. Selecta draws the names from a fixed set of settings, such as Visible beats. A setting can appear even if you changed it back to the default. The list leaves out setting values, playlist names and which Settings pages you opened.

An earlier choice that excluded setting names stays in effect until you turn sharing off and back on in the DJ app. Turning sharing off stops both reports. The listening and download pages never send the list.

## Problem reports

Nothing is uploaded. **Help → Diagnostics → Review report** builds a report with recent log lines. You read it, save it, and send the file yourself to whoever is helping you.

## Optional services

Some library features talk to a service only when you use them, for example a Selecta playlist you open or a VRDex lookup. Those services see the requests you make to them.

**DJ pictures and logos.** While **Show profile pictures** is on, opening **People**, running the Stage or listening in a room asks VRDex for the public profile and picture of the DJs there who share one. VRDex sees your IP address and which profile you asked for. The listening page on the website fetches them through the website, so VRDex does not see a listener's address. If you are signed in to Selecta, **People** and the Stage also ask Selecta which VRDex profile belongs to each DJ who allows friend requests in the room. A profile you connected but did not make public on VRDex is never sent to a room.
