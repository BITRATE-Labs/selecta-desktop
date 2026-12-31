# Bring your own tracks

**You can play a track that nobody else has.** Everyone hears the same deck moves on one mix timeline. Your headphone buttons, blend and level stay on your computer. You choose the moment to press Play.

## Before inviting anyone

Both DJs need internet access and a [compatible version of Selecta](Versions.md) with room codes. The person who creates the room leads the clock first. You can move it while the set plays. A wired connection helps. Keep **SelectaClock.exe** beside **Selecta.exe**. Close external audio inputs before switching modes. Starting or joining a room stops your decks after asking, and saves an open recording in Recordings.

Use **Library → Music folders** to keep checking local folders. New tracks start private. **Library → Import folders & playlists** copies M3U or M3U8 lists once and preserves order and repeated tracks. Each entry must resolve to music in the selected folders. An unchanged list is skipped. A changed one becomes a separate editable copy. The original files stay untouched.

## Start or join

1. Open **B2B**. The first time, enter the DJ name others will see and choose **Continue**. Then choose **Start a room → Start room**.
2. Choose **Copy code**. Send it privately to a friend. They open **B2B → Join with a code**, paste the code and choose **Join room**. A code gives access to the decks and shared audio. Anyone who has it can join.
3. Everyone starts at the same four empty decks. A person joining later catches up to whatever is playing. Wait for **In sync**. The roster lists the DJs who can play. More people can join than there are decks.
4. Press **Record** to save this computer’s stereo mix and replay. Press **Stop** to finish. To keep just one format, choose **Session → Recording settings** before you start. Anyone can record independently.

```mermaid
flowchart TD
  A[My music] --> B{Join a set}
  B -->|Start a room| C[Copy code]
  B -->|Join| D[Paste code]
  C --> E[Shared decks]
  D --> E
  E --> F[Load or take a deck]
  F --> G{Beat ready for everyone}
  G -->|Still loading| H[Check room audio or pick another beat]
  H --> G
  G -->|Ready| I[Press Play]
  I --> J[Mix and finish recording]
  J --> K[Recordings and offline review]
  K -->|I have the edits| L[Mix it again in practice]
```

### Check the room

Open **B2B room** to see people, decks and invitations. Expand **Room settings** to change listing, sharing, control and reaction options available to your role. **Room history** shows the room's creation and the latest 99 joins and departures, newest first, with local dates and times. A brief reconnect keeps the same place. Only DJs see this history. It follows the room when the clock moves and ends with the room.

**Connection details** distinguishes a current timing wait from an earlier audio gap. The totals cover this computer's time in the room. A skipped section means the mixer caught up to the room before the speakers could play it. The recording can still include the complete section.

### Names and colors

In **B2B room**, open **…** beside another person to give them a nickname. Only you see it. Their original name stays in the list, and **Reset** brings it back everywhere on your desk. Nicknames clear when you leave the room.

Select the colored dot on your own row to pick **My DJ color**. Use a swatch or open the rainbow picker to enter a hex value. Other DJs see the color on your avatar, cursor, messages and drawings. Selecta remembers your choice for future rooms on this profile.

### React to a track or leave a message

Open the smiley in the top bar, or choose **React** in the listener player, and pick an emoji for the whole room. To react to one track, right-click its deck's title bar while it plays and pick one from the top row. In the listener player there is a smiley beside each deck under **Track details**. If the track changes first, the menu closes and nothing is sent. Reactions stay with that play of the track.

### Chat with the other DJs

Open the smiley, type in **Message DJs** and press **Enter**. You can keep typing there. If the menu is closed, a new message appears briefly above the decks and a dot marks the smiley. Open it to read the last 24 messages you received or sent in this room. New arrivals don't get the earlier conversation.

Between the messages, chat also shows when a DJ joins or leaves, loads or ejects a track, takes a loaded deck or becomes the owner. A track with a hidden title reads “a track”. Trying several tracks on one deck within 30 seconds leaves only the last. Activity never marks the smiley or pops up. Choose the clock at the top of the chat to hide it on this computer. If you join later, you see earlier joins and departures from the room history, but not earlier loads.

Right-click a message and choose **Delete**, or use the button beside it, to delete it for every DJ. Its place then reads “Message deleted” with the author's name. You can delete your own. The owner and moderators can delete anyone's, after a confirmation that **Shift**-click skips. The clock checks who asks and never keeps the text.

Right-click a name in the chat to add that DJ as a friend, give them a nickname, make a listener a DJ, add or remove the moderator role, or remove them from the room. You only see what you can do right now. With the keyboard, focus the chat, press **Up** to reach a name or a delete button, then **Enter** or the menu key.

To make the other DJs look somewhere, **Alt-click** the spot. Two rings and your name show there on every DJ’s desk for a moment, without a sound. The middle mouse button does the same, except in a track list. You can also right-click the spot and choose **Ping**, or press the ping button beside the smiley and click the spot. You can ping four times a second. Outside a room, **Alt-click** only shows you your own rings.

To add words, hold **Alt**, press the mouse on the spot and keep it still until the ring closes. Type a message and press **Enter**. You can also choose **Annotate** in the smiley menu and click the spot. Click somewhere else to move the draft or press **Esc** to cancel. The click leaves the control underneath alone. Other DJs see your message at the matching control in their layout, or the nearest shared area. This works with cursor sharing off.

To give a heads-up before a transition, right-click the deck's title bar and choose **I’ll cut deck**. This sends a message only. Playback continues.

Chat and annotations each allow up to 120 characters. Annotations and deck messages disappear after seven seconds. Sending a new one replaces your last one.

### Draw on the desk

Hold **Alt** and drag to circle a control or draw an arrow. Release to share the stroke, or press **Esc** before releasing to cancel. It rests for two and a half seconds and then leaves from its last point back to its first, at the pace you drew it and in four seconds at most. Several strokes in a row leave in reverse order. Dragging a track with **Alt** still loads it paused. Choose **Draw** in the smiley menu to draw over a track or playlist.

Use **Alt + Shift + drag** or **Pin drawing** to keep a mark on the desk until you clear it or leave. Right-click a stroke and choose **Remove drawing** to take away just that one. A pinned stroke of another DJ can only be removed by the owner or a moderator. To clear more, open the smiley and choose **Clear my drawings** to remove your marks. The owner and moderators can also choose **Clear all drawings** and confirm. Clearing drawings leaves chat and annotations alone.

Only DJs receive chat, pings, annotations and drawings, even in a public room. In **B2B → Room settings**, the owner or a moderator can turn off **Allow DJ messages and drawings** for the room. Turn off **Show DJ messages and drawings** to hide popups, pings and drawings on your own desk. You can still open the smiley to read the chat.

### Point to a control

On the desktop or in the browser app, the other DJs see your cursor wherever it is in the window, with your name beside it and a short ring when you press. It shows on the same control in their layout. If they do not have that control, it shows in the same waveform, deck, mixer, library pane or bar, and otherwise at the same place in the window. In a track list it shows a relative position, so different sorting or scrolling can put a different song under it. While you are in Settings, Visuals or a dialog, or your friend has Visuals open, it rests dimmed where it was. After a tap on a touch screen it stays at that place. It goes when you leave the window. Cursor messages never include titles, file paths or search text. Guests can point before a DJ passes them a deck. This gives them no control over the mix. The radio page only shows DJ cursors on deck and mixer controls.

Open **B2B → Cursors** to change **Share my cursor** and **Show other people’s cursors** independently. For example, you can let someone follow your mouse while keeping your own decks clear. Selecta remembers both choices in **Settings → Rooms**. If you previously turned cursors off, both choices start off.

The host can turn off **Allow room cursors** for everyone when creating a room or during a set. This stops the room forwarding cursor movement and clears visible cursors. Each person’s choices take effect again when the host allows cursors. Listeners can also hide DJ cursors under **Track details**. Cursor movements stay out of the audio and recording.

### Divide the decks

In **B2B → Room settings**, the owner can turn on **Assign decks to each DJ on join**. Each DJ requests the number of channels on their controller. Without a four-channel profile the starting pair is two decks. The room favors the DJ’s existing decks and preferences and fills from free, empty decks. A reconnect keeps the assignment during the grace period. The room never replaces someone else’s loaded track to make space.

With factory assignments, a complete allocation temporarily maps the controller to those decks. Leaving restores the local order. With too few free decks, check the assignment beside your name and choose the decks you want manually. [Custom controller assignments](Controller-routing.md) stay in effect. **Let all DJs control every deck** is a separate choice, so you can share controls even while each DJ has a place to start.

Use **Other DJs’ decks on this computer** to set the amount of detail. **Auto** compacts the other decks when the room divides them up. **Full controls** keeps all the buttons. **Compact with meters** keeps the header, waveform and a narrow level meter. **Compact without meters** frees the mixer space too. Expand any compact deck when you need its controls. Changing this view is local.

### Mix by hand

- Load an edit onto a free deck. Use the overview to choose a beat even while the track is preparing, when a duration is available. The progress bar in **B2B** shows the common playable section. **Connection details → Recent transfers** shows which DJ is receiving which track and position.
- Wait for **Ready** and press **Play**. Any later move to audio that someone in the room does not have yet waits for it: a click, a beat or phrase jump, a cue, a saved loop, a loop, an instant double, from the screen, pads, keys or a controller. The current passage goes on, and everyone sees a dashed marker at the target. The move then happens by itself, on the beat it would have been on. Linked decks move together.
- A beat jump adds to the one that waits: +16 and +16 is +32. Any other move replaces it. Pause, eject, scratching or a load cancels it. **Cue** stops a playing deck at once, and only the return waits. A held cue preview that you let go in time stays silent.
- After two seconds the move no longer happens by itself and the marker stands still. Press the same button again or click the marker. A move on a stopped deck has no deadline. Pressing **Play** starts the two-second wait.
- A track from another DJ starts as an outline. Its full waveform follows within moments, from the playhead outwards, while most of the sound is still on its way.
- The thin blue strip on the overview shows audio shared by active DJs. The separate stem strip shows local preparation. A jump needs a little audio on either side of the destination. Scratching stops where the audio ends.
- To hear deck 2 privately, bring its channel fader down and light its headphone button. Check the separate output first. The first kick stays out of the master. When you're ready, raise the channel fader and swap the lows.
- New rooms let all admitted DJs control the decks. Only the owner can turn off **Let all DJs control every deck** in **Room settings**. This setting gives spectators no additional controls. Moving a fader or transport leaves the assigned DJ in place.
- With shared control off, to give deck 2 to a friend while it plays, open **Pass deck** on deck 2 and choose their name. They can select **Accept deck** or **Decline**. You keep control until they accept. You can cancel a pending handoff.
- Choose **Decks → Sampler** to [cut a sound](Library-and-pads.md#cut-a-sample). The room has its own pads. Your practice cuts stay local.

### Shared sound and local monitoring

The room has one master EQ and output processor. Everyone hears changes to tone, headroom, level riding, compression, multiband processing, lift, limiting and clipping. The crossfader, channel controls, effects, sampler and audience mic also feed the shared mix. The owner, DJs with full control and DJs holding a deck can adjust the master output. Someone arriving later hears the current settings.

Headphone EQ, headphone level, cue buttons and cue mix belong to each listener. Speaker and booth routing, audio devices and local preview controls also stay on each computer. A change made by a guest in a room does not replace the host’s saved output preset.

### Talk to the other DJs

Choose **Voice chat** beside the faces in the title bar. Only the DJs in the room hear it. The audience, recordings and stream never do.

When you go on air with the [audience mic](manual.md#microphone-and-monitor-recovery), your chat mic pauses so the other DJs hear you only once. You can still hear them. When you go off air, your chat settings take effect again. If you muted yourself or let go of **Talk**, you stay quiet.

1. Choose **Talk and listen** or **Just listen**. Just listen never asks for a microphone.
2. Pick your headphones and press **Play test sound**. Selecta stays on that device. If you unplug it, voices go silent instead of moving to the speakers. If the main mix plays on that same device, Selecta asks before you join, and goes silent if you move the main mix there during a call. Choose **Use it anyway** when there is no crowd. A controller's own ASIO driver can't be compared, so check that one by ear. If your headphones are on the same device as the main mix, send voice to a spare Windows device and add it under **Audio → Computer audio in headphones**.
3. Check that the meter moves. **Hear it back** plays you to yourself two seconds later.
4. Choose how you talk, then **Join**. Next time it is one click.

|                    | How it works                                                                                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Push to talk**   | F8 opens chat while held by default. Use **Hold** or **Toggle** in voice setup or **Settings → General → Keyboard shortcuts**. Windows can watch a supported single key or mouse button while another window has focus. Combinations and letter keys work in Selecta. |
| **Voice activity** | Opens when you speak. It follows the noise in your room, or drag the level yourself. You join muted. Music louder than about half your voice, or heavy typing beside the mic, can still open it or cut you off. Use push to talk there.                               |

Whoever speaks gets a green ring and a glow that grows with the voice: in the title bar, in **People**, above the playlists and on the name of a deck. You see your own too. An amber bar on a picture means muted. **Mute**, **Deafen**, the volume and **Leave** are behind the arrow. Open the room for each person's volume and **Mute for me**. In **MIDI Learn**, the mixer's **Voice chat · Talk** and **Mute** work from a controller.

Voice goes directly between computers, so the other DJs can see your network address. Some home and work networks block direct calls. Selecta tries four times and then shows **Retry**. If the room connection drops, the call goes on for up to 30 seconds. Someone removed from the room is cut off at once.

### Offer a room theme

When you start a room, turn on **Offer my theme to guests** to share the colors you see now. You can also turn it on or off in **B2B**. Selecta offers the current light or dark palette, the eight deck colors and the vocal bar color. Changing your own colors later leaves the offer alone.

On join, click **Mine** or **Room** to preview the desk behind the dialog. Choose **Keep mine** or **Use room theme**. **Esc** cancels the preview. If you are already playing, Selecta skips the prompt. You can switch under **B2B → My theme** at any time while the offer is available.

Your choice lasts until you leave or the host withdraws the offer. Your logo, layout and saved colors stay on your device. Library sharing is a separate choice.

### Share your library

On Windows, open **Library → Sharing** or right-click a playlist and choose **Share**. Choose **All tracks** or one playlist. Start with **This session only** to give one connected DJ access. **All room DJs** includes DJs in future rooms. Listeners cannot browse your library. Private locks always win.

To remember someone, compare the fingerprint in **Devices** with the one on their screen. Choose **Friend** for custom access or **Trusted friend** for browsing, previews and deck loads across the shareable library. Saving trust applies to that device, even if the DJ changes their name. A new device needs a new grant. Selecta exchanges a stable public device key with other compatible DJs in the room. The room clock forwards requests and responses.

Playlist permissions take precedence for that list. Within each scope Selecta checks the session, device, trusted friends, all friends and room rules in that order. Hiding a playlist leaves individual tracks accessible through any other share that includes them. Choose **Block** for a specific exception.

Click a DJ's picture in the row above the playlists. You see the same folders, playlists and order as in their own library. Folders with nothing shared are left out. Choose a playlist and right-click a track for options. Previews play a short sample on this computer's default output. Loading sends the track to the room and leaves the deck paused. **Download** saves an original file in **Data/Downloads**. Download and playlist editing permissions start off. Withdrawing a grant stops future requests. It cannot recall audio that has already arrived. Sharing needs both desktops and the room clock online. It does not upload your library to Vault.

Drag a shared track, several, or a whole playlist onto one of your playlists. Beside them, for example on **Playlists**, it makes a new one, and so does **Copy to My playlists** in the menu of the shared playlist. A track you already have goes in as your own file. The others keep their title, artist, key, tempo and length and show the sign for missing audio. They are never shared on. You can load one whenever its DJ is in a room with you and allows it, also in a later room. It becomes a normal track when that exact file joins your library.
Tracks of a linked library, such as Rekordbox, are listed too when Selecta has never opened them, with the title, artist, key, tempo and length from there. When a DJ loads, previews or downloads one, the owner's computer reads the file first, which takes a moment. It then joins the owner's library like a track they loaded themselves. A track whose file is missing is not listed. If reading shows that a file has the same sound as a private track, it is refused and gets the same lock. It is also refused while a private track of the same length can't be read, as with its drive unplugged.

### Edit a playlist together

On Windows, right-click an unlocked playlist you made and choose **Share…**. Under **This session only**, pick a DJ or **Everyone here**. Check **Add tracks** to let people append tracks. Check **Reorder & remove** to let them change the order or remove entries. Choose **Save changes**. Choose **Preview** and **DJ** separately to let them hear or load your tracks.

Open the playlist under the DJ who shared it. Drag tracks into it, or copy and paste them. Drag an entry to move it or right-click and choose **Move up** or **Move down**. **Delete** asks before removing entries. **Undo** restores the removed entries. The owner's playlist changes as you work. Removing an entry leaves the music file alone.

When you add your own tracks, **Use owner’s copies only** uses files the owner already has. **Add & share playback** lets the room’s DJs load and preview your tracks until you leave or choose **Stop sharing these tracks** in Sharing. It grants no download permission. The owner keeps the playlist entries after you leave. An entry waits for audio until a local copy or a shared copy of that exact file becomes available.

### Keep a dubplate private

New tracks in watched **Music folders** start private. A one-time folder import has an optional **Keep these tracks private** checkbox. Linking a Rekordbox collection does not lock every row. A room still needs a sharing action to add a library or a playlist.

Locking a track protects known exact audio copies, including files with different tags. Locking a playlist protects its members and their known exact copies throughout your library. Removing a track from that playlist or unlocking the playlist releases that protection unless a separate track lock or another private playlist still covers it. Similar names and suggested matches do not carry the lock. A version that inherited protection can be unlocked on its own with **Unlock this version**. The original stays protected.

A lock stays when you edit a file's tags or replace the file at the same path. It also follows a track in a linked library, such as Rekordbox, when its file moves. To share the new version, right-click it and choose **Remove track lock**. Selecta prefers to hide a track too often, so check for the lock if a friend can't see one.

**After an update from 0.7.12.** A track in one of your **Music folders** that you unlocked in 0.7.12 stays unlocked. Elsewhere 0.7.12 kept no record of why a new version of a private file had no lock, so Selecta makes it private again and names up to five such tracks once, when it opens. If you go back to 0.7.12, everything that is private here is private there. After that, 0.7.12 treats each of those locks as your own.

Room previews start enabled and can send short sections to everyone after you hover or select a track in a playlist. A deck load takes priority over a waiting preview. Changing the selection cancels preparation once no deck or preview needs the old edit. Turn off **Settings → Rooms → Share previews in B2B** to stop this. Private tracks skip previews. If someone else loads a track you keep private, your computer downloads theirs and doesn’t tell the room that you have it. To play one, use its load action and choose **Share once and load**. Everyone in the room can hear and record it. The lock remains for future loads. **Also unlock it in my library** is off unless you check it. **Cancel** leaves the track private.

A shared selection can send the full decoded audio. Participants can record the output. Locks cannot recall audio already sent. File paths and the original container stay local. Files received from other DJs never appear as new songs in your library.

## Public rooms

When the last DJ disconnects, the room drops off the public list. Reconnecting during the grace period restores the listing. Once the last DJ leaves or times out, the room closes for remaining listeners.

New rooms start private by default. Choose **Private** or **Public** next to **Room name**. The public list uses your DJ name if you leave the room name blank. During a set, the owner can choose **Make public** or **Make private** in **B2B** and confirm the change. This changes only the current room. People already in the room can stay. Check for **Listed** to verify that the relay accepted a public listing. A listing expires within 30 seconds of the leader's computer going offline. Only rooms started with a code can be listed.

The public list shows the room name, the owner's DJ name and how many people are listening. It loads when you open **B2B** past the name step, and refreshes every 10 seconds while it is on screen. A room that needs a newer app, or uses an older format, says so and can't be joined.

Choose **Join** to enter as a **listener**. No code is needed:

- You don't need a DJ name. Choose **Just listen** at the name step. Without a name you only add to the audience count.
- The title bar shows **Listening**. You hear the mix and see the decks, but the mixer stays off and **Take deck** is hidden. Your computer sends no track previews.
- You can react anonymously without interrupting playback. If you ask to play without a name, Selecta asks for one and joins the room again with it. That takes a moment and doesn't change the music.
- Room reactions float briefly in the title bar. Track reactions appear by the matching deck. You can still click through them. On the DJ desk, turn off **Show reactions on this computer** to hide both. Each person can send one reaction per second, up to eight per second for the room. A busy connection may skip a reaction to keep the music moving.
- The owner can click **Make DJ** beside a named listener to give them access to all decks. With room-wide control off, **All decks** on a DJ’s row toggles their individual access. Turning it off keeps them in the room as a DJ. Individual grants end when the DJ leaves, ownership changes or the owner switches the room-wide setting. Library sharing is separate.
- Updated rooms show the supplying DJ’s memory cues, hot cue slots and Smart Cue positions on each deck. They stay with that selection, even if someone else takes control. Cue names and private notes stay local.
- **Request to play** sends your name to the owner and moderators. The panel shows **Waiting for the host**. **Cancel** takes the request back. If they decline, you see **The host said not now** and can ask again after a minute. Each further request in vain adds a minute, up to 15.
- Loading a track or pressing Play, Cue or a pad on a deck you could use as a DJ opens **Join as DJ?**. **Ask to play** waits for the host. In a room with **Automatically approve new DJ requests** the button is **Join and load** or **Join and play**. Selecta does what you started once you are a DJ. Close the window to drop it. Knobs, faders and jog wheels never open it.
- The owner, the moderators and the leader see each request over the bottom of the library, or over the title bar while the library is closed. It never covers a deck or takes the keyboard, and it stays until one of them answers. While another app is in front, Selecta’s taskbar button flashes. **Accept** makes the listener a DJ who can take a free deck like anyone else. At most eight requests wait at once.
- **Never** asks once more and then refuses this person for good: also under another name, after they come back, and in later rooms that you own. They see the same as after **Decline**. The menu beside a listener has it too, as **Never let ask to DJ…**. The owner finds the list under **Never ask to DJ** in the room settings and can choose **Undo**. Selecta knows the app or browser, not the person: another computer, another Selecta profile or cleared browser data is someone new. **Remove from room** and unlisting the room still work then.
- Even without a request, a DJ can give a deck to a named listener with **Pass deck**. The listener plays only that deck.

The owner and moderators control **Allow requests to play** and **Allow reactions**, both on by default. They can set them when starting a room and change them in the **B2B** panel. Turning requests off clears the waiting requests.

The **B2B** panel counts everyone listening and lists the named listeners. Named listeners also appear under **People** with a **Listener** badge. Open the menu beside one and choose **Remove from room**. This keeps the room code, since a listener never had it. A removed listener can rejoin from the list as someone new. For persistent trouble, unlist the room. Anonymous listeners are only counted.

A room holds eight listeners. When it is full, joining says **Room is full**. Passing leadership disconnects listeners and unlists the room. The new leader can list it again.

**What a listing makes public.** A private room keeps the property described below: the relay cannot read its traffic. A listing publishes a separate listener key with the room. Anyone who reads the list can use it, and that includes whoever runs the relay. With it they can join as a listener, or decrypt the traffic sent to listeners: the mix moves, the roster with names, track titles and the decoded audio. Traffic to and from DJs who joined with the code still uses the code's key. A listener promoted to DJ keeps their listener connection, so their traffic stays readable the same way. The code itself never reaches a listener.

### Listen in a browser

The listener volume starts at **100%**, halfway along the slider. Move left to silence or right for up to **200%**. Mute remembers the level. It affects only what you hear.

The player shows a waveform, title and artist for each track you can hear. Up to four tracks stay visible through short breaks. A private or untitled track appears as **Secret song**. Listeners don’t receive covers.

Expand **Track details** to see what’s on each deck, who’s playing it and which channels you can hear. Compact links start with details open. Listening links start with details closed. Choose **React** to send a reaction without entering a name. The full DJ app has a **Watch full decks** action under track details and **Back to player** in the header.

The Selecta website plays a room in a desktop browser, from the public list or with a room code. It joins as a listener, with the listener key, even with a code, and never counts in votes. No listener, on a desktop or in a browser, holds up **Ready** or pauses a deck: one whose connection falls behind hears a gap instead. Reactions work immediately. Asking to play requires a name and can briefly interrupt listening while the page rejoins. If the host accepts a request, the same page becomes the desk. A **Direct DJ access** link opens the desk as a DJ at once.

When the room code changes, a listener who joined with the code follows the room to the new one. If their connection drops at the same time, the room keeps their place for four seconds so the same page can catch up. The old code stops admitting new people immediately. If the page still can't reconnect after four tries, ask the host for the current code.

A browser joins at the current moment instead of replaying the set so far. It tells the clock so in its hello, and the clock then admits it as soon as it has the audio around each playhead, about a second of transfer. A listener's mix stays close to the desktop's, not the same: Auto gain starts fresh. If the host's had lifted a quiet set, the browser starts quieter by up to that lift (2 dB by default) and catches up within about 15 seconds. If the host's was cutting, the browser starts without the cut. Upward compression catches up within two seconds. The rest of the mix matches within a second of joining, but for key lock and effect tails.

A browser DJ joins the same way. Once live, it asks the clock for the room's older moves, a few at a time. When it also has the whole tracks on the decks, it mixes the set again behind the mix it plays, at three times the speed, and takes over with a 5 ms fade. From then on it has the room's mix, as a desktop DJ has. If a track leaves the decks before its download is complete, the browser begins again with the oldest track still loaded. Both mixes together take at most two thirds of the audio thread's time: a slow computer needs longer, and one that can't mix faster than the room plays keeps the close mix. The browser's sound can still differ from the desktop's in the last bits: its maths functions are not those of Windows.

A desktop DJ still receives the whole set and the audio already played before it joins, but it first mixes only the last 20 seconds of it, in small steps between the room's messages, and goes live once it has caught up with the room. A slow computer that once replayed a long set from the start, fell behind and reconnected over and over now catches up in seconds: twice as fast as real time takes about 20. Twenty seconds lets the master bus settle, so the DJ hears the host's level, but this mix is only close to the room's: key lock and Auto gain work in steps counted from their own start, and older effect tails are missing. Meanwhile the whole set is mixed in the background. Once that has caught up, it takes over with a 5 ms fade, and the DJ hears the room's mix sample for sample. A DJ who reconnects goes on from the mix they had, so only the time away is mixed; up to 20 seconds away, they go live with the exact mix. The app log says when the exact mix took over. The clock drops the moves from before the oldest track still loaded. A DJ who joins after that still gets the exact mix, unless Auto gain or the limiter was switched on again before those moves: then Auto gain can differ slightly. If the join is still catching up after 15 seconds, the app log says how far behind it is.

A browser can't send WebSocket headers, so it dials `/v1?v=1&room=<id>` from an allowed page. The relay can't refuse a browser with an HTTP status the page could read. It accepts the socket and closes it: `4404` no such room, `4429` room full or too many connections, `4426` the page is older than the relay's browser lane, `4400` an invalid request. Desktop connections keep their HTTP statuses.

## Move the room to another computer

In **B2B → People**, open the menu beside a DJ’s name. As leader, choose **Pass leadership → Send offer**. They choose **Accept**. Wait until their **Leader** badge appears before turning off the old computer. Copy the new room code for anyone joining later.

The leader’s computer keeps time, orders moves and distributes audio. While everyone connects to the new leader, the old clock keeps running. If a connection fails during setup, the old clock stays in charge. Let new tracks and sample pads finish loading before trying again. Each existing recording keeps its own start time. Passing leadership leaves the deck controls where they were.

The first clock runs in **SelectaClock.exe** on the creator’s PC. After a handoff the clock runs inside the new leader’s app. **Pass leadership before closing the app or shutting down that computer.** If quitting would disconnect other DJs, the app asks first. If a leader leaves the decks while their clock is still running, someone else can choose **Lead here → Move clock here**.

### Who can manage the room?

- The **owner** can make or remove moderators, remove a DJ and transfer ownership. A new owner gives up their moderator role. The previous owner becomes a participant. If the owner leaves, the room selects a successor, favoring a connected moderator.
- A **moderator** can remove participants. The **leader** can be anyone, including the owner or a moderator. Leading changes where the clock runs and confers no extra voting rights.
- With three or more DJs, any DJ can start a removal vote on another DJ except the owner. More than half of the DJs present when the vote starts, excluding the subject, must vote to remove within 45 seconds. The proposer counts as one yes. Removal replaces the room code. Share the new one only with people you want in the room.

### If someone leaves

**Leave room** releases your decks to the others. An open recording is saved in Recordings. If you started it yourself, Selecta asks first with **Save and leave**. Someone else can take a playing deck without stopping it.

To end the set for everyone, the owner or current DJ leader can choose **B2B → Close room… → Close for everyone**. Playback stops for DJs and listeners, the room disappears from the directory and its invites expire. This action requires a compatible room clock and is unavailable during a leadership change.

For a brief network interruption, leave the window open. The client retries the same code and catches up before accepting more commands. A recording goes on after the reconnection, with silence for the time away. If the room’s clock started over, or you were away for more than an hour, the recording is saved and a new one is needed. During a longer absence a deck can change hands. If the supplier left before all the music arrived, **Partial** shows the remaining buffered passage. The deck pauses before missing audio. Choose another buffered position or reload from a local copy.

If the clock computer goes offline there is no automatic move to a second computer. Start a new room on an available computer.

### When a room goes wrong

Every clock writes to **selecta.log** in its computer’s [Logs folder](manual.md#when-something-goes-wrong), also after the app that started it has closed. A room therefore has its full story in one file, on the computer that led it. Lines call people by role, such as `Dj(2)`, never by name, code or address. The clock’s lines begin with its own number, such as `room 4312.1:`, because two rooms can write to one file and each counts its people from `Dj(1)`.

- Once a minute, and at each pause, refused press or drop, there is one line per person: round trip, seconds of audio held ahead on each playing deck, and the pages sent to them and requested from them. The speed counts only the time when pages were queued, without the round trip, and is left out if that was too short.
- A deck pauses for everyone only before sound that has not reached the room's clock. When a DJ is late with sound the clock has, that DJ hears a gap and the music goes on for everyone else.
- A pause, a refused press or a deck that waits over a second says which page was missing, and whether it was stuck at the supplier or on the way to a receiver. A page on the way can be held up at either end: the clock computer’s own upload carries every page. If the page only just reached the clock, the line says how long the supplier took. A held control makes one report a second.
- A join says how long it took, how many pages arrived first and the size of the move history.
- A burst of loads and fader moves does not end a link. While messages wait to leave, a newer fader position replaces the waiting one and an ejected track takes its pages with it. Moves the room accepted all arrive, in order. A link ends after three seconds of silence, after ten seconds in which nothing gets through, when a move has waited more than ten seconds although the link still moves, or when over 32 MB of room messages or 8 MB of audio wait. The last two are logged as too far behind. The app then connects again and joins at the current time, so one slow connection can't hold up the room's loads for long. While someone joins, the set so far may take as long as it needs, and what waited behind it has ten seconds to catch up.
- A line also appears if the clock itself stood still for over half a second. Pauses in the ten seconds after that blame nobody.

If the connection with the same person holds up the room twice within three minutes, the leader sees one message about it, at most every five minutes. Stalls while someone is joining, or in their first 30 seconds, don’t count.

## Review later

Press **Record** to save both replay and a stereo WAV on this computer. **Replay** keeps the actions, levels, positions, waveforms, DJ names and room timing. **Master WAV** keeps what went to your master output, including a friend’s music. You can turn either format off under **Session → Recording settings**. With the exact local edits, replay can reconstruct the sound. For any music you don’t have locally, keep the WAV to listen alongside the timeline. Replay alone still lets you inspect the data. **Mix it again** requires the local edits for the practice cues. You can favorite and annotate passages without sending any live controls.

To compare two recordings, line them up by their saved room start frames. Each WAV contains the mix assembled on that computer. A recording can sound continuous even when a device went quiet. Check **B2B → Connection details** for interruptions before using a WAV to assess live playback.

## What goes through the service

Both computers make outbound connections to the Selecta relay on Cloudflare at `selecta-rooms.basicbit.net`. You can be on different networks. Selecta uses the code locally to derive a room identifier and a separate encryption key. The relay routes encrypted packets using that identifier. It can see connection addresses, timing and traffic volume. It does not receive the code, key, track titles or audio in plain text. Participants can hear, record and retain anything shared with the room.

The relay needs to stay online. The computer with the **Leader** badge still runs the clock, and each computer mixes the audio locally. You can practice offline without contacting the room service.

## How alignment works

The clock allows 96 ms for timing messages and buffering. Each computer estimates how much time the message spent in transit and buffers the remainder, keeping at least 56 ms for network variation. The delay from pressing Play to hearing the first beat also includes the trip to the leader, the controller and the sound device. Computer clocks and network paths differ, so speakers in separate rooms may play the same mix a few milliseconds apart.

The supplying computer reads and checks the whole file, decodes it once to stereo at 48 kHz and sends quarter-second blocks on demand. The room serves the playhead, then the places waiting moves need, then loop entrances. Hot cues, memory cues and saved loops of a loaded track come before the rest of it. When more than four people connect, the clock spaces out the background transfers for each listener. The pages around a new seek still go first. Audio uses a separate connection from controls. Exact 16-bit samples can travel as integers. Other samples travel as their original 32-bit float values. Each block is checked before use. The waveform outline comes with the track’s description. Once a deck can start, the supplier’s finished waveform goes ahead of the rest of the sound, in up to eight parts of 48 KB. Audio that a playing deck needs always goes first.

If you already have the track in your library, your computer plays your copy instead. It counts as the same track if the file is identical or holds exactly the same samples, such as a FLAC with other tags or a WAV of it. An MP3 of a FLAC never does. As soon as the track is on a deck, your computer decodes its file, and the supplying computer hashes its whole decoded track. Meanwhile the clock sends only the pages around the playhead, so the deck is ready at once. If every sample matches, nothing more is sent. If not, or after 15 seconds without an answer, the rest of the download goes on. With no such file, a private one, or a file on a network drive or in the cloud, the whole track downloads. The clock collects from the supplier only what someone in the room still needs. If the supplier leaves, a DJ who has the whole track supplies it. Listening in a browser always downloads. The app log says for each track whether it was your own copy or a download, and how many megabytes arrived.

The clock orders accepted moves at a particular sample. Every client uses the same Rust mixer. Its audio output waits for the clock to confirm which samples are safe to play. The leader also sends a small copy of the time on the audio connection. A DJ can use that copy during a brief delay only if they have every move up to that point. A missing Play or fader change still causes a wait. If a device runs at a different rate, a filter converts the complete mix and the headphone feed together. At 44.1 kHz this step adds about 1.5 ms before the driver's own buffers. Native 48 kHz solo playback skips the filter. Device-rate correction moves the entire output together. It never shifts one deck against another to catch up. A delay can still make a press feel later or briefly stop local sound. The room panel reports timing waits. The recording folder includes **output-holds.json** when an output wait occurs during recording.

A stalled link or sound device can leave the mixer behind the room. Once the timing data arrives, the mixer processes the missed section at once, with every move at its own frame, while the speakers stay silent. Then the sound goes on at the room’s time, with a 5 ms fade on each side of the gap. The speakers cannot play the missed section retroactively, but the recording includes it and stays on the room’s time. **output-holds.json** keeps the local silences. **output-recovery.json** records the sections processed during catch-up. Both files use pairs of start frame and frame count at 48 kHz, measured from the start of that recording. The app log has one line per stall, or one every ten seconds while it lasts. Three seconds without any timing data, or ten seconds of catching up, still end the connection and the recording.

Pages and timing messages use separate connections but share your internet line. Over the internet a page leaves in slices of 8 KB every 2.5 ms, at most 26 Mbit/s to each person. While your line carries that, a timing message waits behind a slice, not behind whole pages. On a slower line pages still queue in front of it. While a DJ’s answers to the clock are more than 40 ms later than usual, the clock holds back background pages to and from that DJ. The pages around a playhead, the next four seconds of a playing deck and the sampler pads still go. If the longer delay lasts, it counts as usual after a few seconds and the background pages go on.

More listeners use more connections, memory and bandwidth. A stereo float stream consumes about 3.1 Mbit/s per deck per recipient at normal speed before overhead, with extra traffic while preparing and sending ahead. The roster has no fixed DJ count. Practical capacity depends on the network and the computers. The leader's computer uploads every stream, so with two decks playing each extra remote person adds about 6 Mbit/s to its upload.

The audience mic travels with the moves. The speaking DJ's computer sends 20 ms pieces, coded to 4 bits a sample, about 270 kbit/s to each person. The clock gives each piece its place in the mix, 40 ms ahead to cover jitter, and nobody mixes a moment before they have what the mic says in it. A piece that comes too late is left out for everyone, so all mixes stay the same. When pieces are late again within ten seconds, the clock allows more delay. Someone who joins later gets the voice since the oldest loaded track, up to the last five minutes of it. If more was said, their Auto gain can differ slightly.

## What a room costs

Everything between computers goes through one Cloudflare Durable Object per room. Cloudflare charges for messages into that object and for the time it stays awake, not for bandwidth. Prices checked against Cloudflare's pricing pages in December 2026 on the Workers Paid plan: $0.15 per million requests after one million a month, with incoming WebSocket messages counted 20 to 1; $12.50 per million GB-s of duration after 400,000 GB-s a month, at 128 MB per object; no charge for data transfer.

A remote participant (DJ or listener) on the internet buffer sends about 190 messages a second into the room: 125 timing reports, about 42 backup timing copies, 4 audio pages and 4 acknowledgements per playing deck, plus keepalives. That is about 34,000 billed requests an hour. A room with music flowing never sleeps, so it uses 460.8 GB-s an hour.

| One hour, two decks playing       | Remote people | Billed requests | Duration   | Cost after included usage | Audio through the relay |
| --------------------------------- | ------------- | --------------- | ---------- | ------------------------- | ----------------------- |
| 2 DJs, no listeners               | 1             | 34,200          | 460.8 GB-s | $0.011                    | 2.8 GB                  |
| 2 DJs, 4 listeners                | 5             | 171,000         | 460.8 GB-s | $0.031                    | 14 GB                   |
| 2 DJs, 8 listeners (listener cap) | 9             | 308,000         | 460.8 GB-s | $0.052                    | 25 GB                   |
| Relay cap, 20 people              | 20            | 684,000         | 460.8 GB-s | $0.108                    | 56 GB                   |

Two linked computers use the same relay. Their connection stays open without waking it. They ask each other every two seconds only while a list of the other is on screen or one of its tracks is on its way.

The leader's own app talks to its clock on the same computer and costs nothing. The monthly allowance covers roughly 29 remote-person-hours of requests. The free plan's 100,000 requests a day cover about three, so the relay needs Workers Paid.

Hard limits keep an unadvertised public room from running up a bill:

| Limit                          | Value                                                         | Where          |
| ------------------------------ | ------------------------------------------------------------- | -------------- |
| Connection attempts            | 180 a minute per address                                      | relay          |
| New rooms (leader connections) | 10 a minute per address                                       | relay          |
| Listing updates                | 20 a minute per address, which keeps about three rooms listed | relay          |
| Paired lanes per room          | 40, which is 20 people                                        | relay          |
| Unanswered dials per room      | 32, closed after 10 seconds                                   | relay          |
| Abandoned leader               | closed after 30 minutes without any lanes                     | relay          |
| Listed rooms                   | 100                                                           | relay          |
| Listeners per room             | 8                                                             | leader's clock |
| Waiting requests to play       | 8, one per person, one minute after a decline                 | leader's clock |
| Reactions                      | 1 a second per person, 8 a second per room                    | leader's clock |
| Message size                   | 2 MiB                                                         | relay          |

Cloudflare documents a soft limit of about 1,000 requests a second for one object, and incoming WebSocket messages do count as the object's requests. A full room was measured on the live relay on 18 December 2026: two DJs on four decks and eight browser listeners, nine remote people, sent 1,936, 1,639 and 1,528 requests a second into one object in consecutive whole minutes, with no errors, no throttling and listener gaps under 0.1 second. An idle remote person sends about 175 a second. Measure again before raising the listener cap.
