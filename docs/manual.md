# Selecta for Windows

On your first desktop launch, type a DJ name if you want one, choose a starting setup, then choose **Open decks**. Other DJs see the name in rooms. Change it later from your name in the title bar. Choose **Customize** to adjust how tracks load, turn off [usage sharing](Privacy.md#usage-reporting), or check your speakers, controller and music libraries. **Skip setup** opens the decks from there. Return to these options through **Help → First-time setup**. Joining rooms and mixing locally do not require a Selecta account.

**Selecta preferred** is selected first. A double-click finds a free or quiet deck and a suitable match can start in sync. Turning the jog wheel adjusts timing while keeping tempo. **Rekordbox-like** loads paused at the cue. You start playback and Sync yourself, and turning the wheel switches Sync off. You can change the individual controls in **Settings → Decks** and **Live load** at any time. Existing profiles keep their choices.

Open **All keys** and pick a pair such as **4A / 7B** to find F minor and F major together. Select **A only** or **B only** before choosing a single key. In note notation these options are **Minor** and **Major**.

In each library pane, the buttons beside Key and BPM follow the master independently. Choose **A & B**, **A only** or **B only** while following the key. Entering your own BPM or picking a key stops that filter from following. Click the active button again to clear it.

**New playlist** opens the playlist in the same pane after you name it. The play icon with a plus beside the sidebar button appends playing tracks in deck order, including muted decks. It skips duplicates and tracks unavailable on this computer.

In rooms, a dashed marker on a playing deck shows a jump waiting for audio. It needs another click after two seconds. See [room buffering](Rooms.md) for controls and exceptions.

In **Settings → Decks**, choose **Rekordbox-style** to load paused at the usual cue, **Assisted** to prepare a starting position and wait for Play, or **Automatic** to start matched tracks in sync. Live load switches between Automatic and your last paused mode.

With **Selecta preferred**, double-clicking a library track uses Live load. Smart deck loading lowers the channel fader to zero only when that double-click actually starts playback. Raise the fader to hear it. A paused load keeps the fader where you left it. In this setup the first track loads paused at 0:00, even if you switch Live load off. Turn off **Start at 0:00 when no other deck is playing** in **Settings → Decks** to use the usual start point instead. With a playing reference and **At drop** selected, Live load brings the new track in so that its drop lands on the playing track’s next drop, if that starts within about one phrase. While a drop is running, the new drop lands on its next phrase, or where the drop ends if no phrase is left. The new track needs at least 1 beat before that point. In an intro, build, break or outro with no drop close enough, it lands on a phrase near your preferred start. That is one full phrase before the first drop unless you choose another. A 64-beat build followed by a 32-beat hype section starts 96 beats before the drop. If the new track’s intro is too short for the next phrase, Selecta tries half a phrase earlier, then other 16-beat steps.

In **Edit track**, click a kick and press **Downbeat here** below it. A click near a beat lands on that beat. Further from any beat, or with **Alt**, it stays exactly where you click. If confirmed markers fall off the new grid, compare **Keep audio positions** and **Snap to new grid** before saving. A delayed bass hit moves with its drop. Cancelling discards both changes.

Open **Grid** on the deck and choose **Phrase markers**. Pick a spot on the waveform, then click **Move here** on the section you want to adjust. Its bass hit moves by the same amount. Hollow diamonds mark suggestions. Confirming or editing one fills it in. Track suppliers share the current markers with the room. Corrections stay in your own library. **Layout → Track phrases and drop numbers** shows numbered boundaries on the stacked waveforms. Estimated boundaries use 64 beats between known sections.

In **Settings → Decks**, **Start muted** lowers the channel fader for Live load. The track can play silently until you raise that fader. If your controller preset prevents the move, Selecta leaves the track paused.

Choose a controller preset during setup or in **Settings → Controller**. **Assisted** allows automatic changes and uses Instant pickup. **Manual** allows mouse edits, blocks automatic moves of mapped controls and uses Catch. **Hardware only** locks mapped knobs and faders to the controller and uses Instant. These restrictions apply while the controller is connected. Sync can still follow another deck.

Under **Knobs and faders**, choose who can move each control and how it takes over. Enable **Show physical positions when they differ** to see a second mark when the hardware and the mix disagree.

- **Catch** shows an amber, dashed mark. Move the control to the live value to take over. A fader that must reach zero first says so in its hint.
- **Instant** shows a solid coral mark. The next hardware movement sets the live value.

The mark follows the rule in effect. In a room with other DJs, the crossfader, channel faders, EQ, filter, trim and master use Catch so an out-of-position controller cannot make the mix jump. Catch can also apply temporarily after a deck change. Choosing a preset again replaces individual choices.

Use the button beside **Live load** to choose an entry. **At drop** matches the incoming drop to the playing track. **1 phrase early** matches the beginning of the incoming track’s lead-in to the next full phrase on the playing deck. Short intros fall back to a reachable drop. A saved mix point or an explicit Drop Preview selection takes priority. Paused loads keep their own start setting.

## Save a moment from your set

Desktop saves a session automatically. It starts when a playing deck with its fader up, a sample pad, a microphone or a line input can be heard on the master, and goes on through pauses and quiet passages. After five minutes with nothing playing and no input open, or half an hour without a sound, Selecta saves the session with ten seconds of silence at the end. The next sound starts a new one. A session without a sound or a flag is not kept. Closing Selecta or changing rooms also saves the session. **Session → Finish recording** saves it without stopping the decks. You never have to finish a recording to map a controller, preview a sound or change settings. A recording you start yourself only ends when you finish it, when you leave the room or when its drive is nearly full. After ten silent minutes Selecta reminds you once. Turn off **Settings → Recording → Save sessions automatically** for manual controls. A long session can span several WAV files in the same folder. If one is missing, the recording still opens and that part is silent.

If the room connection drops, the recording waits and goes on when you are back. The time away stays in it as silence, so it still lines up with the other DJs’ recordings. After more than an hour away, or if the room’s clock started over, the recording is saved. Selecta then starts a new automatic one, but one you started needs a new press.

Silence takes almost no space on the drive. A copy of the WAV on another drive can be larger, because it stores the silence in full.

After an interruption, open **Recordings** to recover the last checkpoint. Selecta saves one about every two seconds. Recordings with replay data also recover phrase markers and edits through that point, including delayed bass hits. A WAV alone contains audio only.

Press the gold **Flag** to save a moment without interrupting your mix. Flags use this recording’s clock. Find them on the review timeline and under **Notes**. You can remove a flag without losing your note or favorite. For recordings with a WAV, click a flag in **Recordings** to trim around that moment.

**Session → Switch to performance mode** keeps the flag and hides live clipping. Switch back to practice mode to edit while recording. Your choice is saved locally. Both modes leave your audio settings and saved recordings available.

In practice mode click **Clip** while recording the master, or open a saved mix in **Recordings**. The editor holds the audio captured so far. Recording continues. **Use latest audio** refreshes that snapshot. The overview shows every flag in the snapshot. Click a flag time to center the current clip on that moment without changing its length.

**Play** or Space plays the clip from In to Out as the WAV will sound, with its fades. Click the time line above the waveform to play from there, for example just before Out. Changing In, Out or a fade stops it.

Check the output beside **Play**. Clip and set previews use separate headphones when available, including during a replay. With only a main output, anyone listening to that output can hear the preview. It works only in idle solo practice or a paused replay. Starting playback, recording, input monitoring, a room or a master feed stops a main output preview. Changing the output stops the preview on either pair. You can still save a clip without playing it.

The Selecta OBS feed and recordings leave out the preview. OBS Desktop Audio can capture anything played on the device it records.

**Speakers** at the bottom adjusts playback on this computer. Click the speaker to mute or restore it, or double-click the slider to return to full level. Recordings, the OBS link, separate headphones, booth and other DJs keep their levels.

```mermaid
flowchart LR
  A[Clip] --> B[Set In and Out]
  B --> C[Adjust fades]
  C --> D[Save WAV]
  C --> E[Save and copy]
  E --> F[Paste the file into a chat]
```

Drag the handles or choose **In** or **Out** and step with the arrows. Use **Snap** for the beatgrid near the selection and **Free** to move one frame at a time. The grid uses a single tempo and can drift over tempo changes. With no grid, divisions are in seconds. Pull either edge of the overview to zoom. **Ctrl+Enter** saves the selected audio and copies the file. Find it in **Data/Clips**. Fades affect only the 48 kHz stereo share copy.

Selecta checks tempo, beat timing and downbeats on load. **87 → 175 BPM** means the file tag may be in half time. **MP3 beats 25 ms earlier** means the measured difference matches a possible encoder delay. Check the suggestion by ear before accepting it. Manual grid adjustments take priority.

The waveform stays visible while Selecta checks the grid. On a fresh, paused load, a beat measurement verified across separate sections can replace a conflicting imported grid or a half-time or double-time file tag. A playing deck, your manual timing and a grid you chose to keep stay in place. A different timing can still highlight **Grid**. The controller’s browse knob keeps navigating the library.

Open **Grid → Beatgrid** to compare the BPM in use, its source and the Selecta estimate. **Preview original** lets you hear the previous timing after an automatic change. Save to restore it. You can also preview the measured grid, decline it with **Keep grid** or use **Filters → Needs grid review** to find outstanding differences. In rooms the DJ supplying a track reviews its timing. [Linked Rekordbox cues](Rekordbox.md) can follow an imported beat when both grids agree on its tempo.

On a deck, use **Save memory cue** to mark the nearest beat. In **Edit track**, use **½** or **×2** beside the BPM to halve or double the BPM. For example, **×2** changes 87 BPM to 174 BPM. Preview the spacing before saving. **−5** and **+5** move the grid by 5 ms, or by 1 ms with **Shift**. Crossing zero wraps to the next downbeat. Save the grid when it sounds right.

**Using the portable app?** Open **Selecta.exe** in the extracted folder. Keep the folder together in a writable location. The portable app stores your library, preferences and recordings in its own **Data** folder. If you copy **Selecta.exe** out on its own, it says that files are missing when it starts.

**Using the installed app?** Open **Selecta** from Start. Your [local Rekordbox collection](Rekordbox.md) opens automatically when available. Your library and recordings live in `%LOCALAPPDATA%\Selecta\Data`. [Windows setup](Installation.md) explains how to update or remove this copy.

Choose **Library → Music folders** once and select the folders where you keep music. Selecta picks up new tracks in those folders and their subfolders while idle. Leave **Prefer lossless copies** on to use a matching lossless file for a Beatport entry when available. [How the app compares recordings](Connections.md#find-music-on-this-computer)

For uncertain matches, open [Library → Beatport](Connections.md#use-a-beatport-track) and select **Playlists → Need files**. Double-click a ready track to load an empty deck, then press **Play**.

This unsigned x64 build uses Windows audio and the Microsoft Edge WebView2 Runtime. A computer missing WebView2 needs the runtime before going offline. You can play without an account or a development environment.

**Review a double.** Open **Recordings** and choose **Review** on a saved set. Select a deck below the timeline to see when it was audible. Press **Listen** to hear an entry. The **Bass** arrows jump between changes. **Mix it again** loads the same tracks at their saved cues, offline, and starts a new replay recording.

## Set up the desk

- **Stacked** opens with four moving waveforms above the decks. The white line is now. Decks 1 and 2 sit above 3 and 4. Each deck has a small overview of its whole track, with the part before the playhead dimmed. Read the center section from left to right as 3, 1, master and phones, 2, 4. Blue shows lows in the waveforms, orange shows mids and white shows highs. Each band keeps its own height, with lows at the back and highs in front, so brown is mids over lows. The overview stacks the three bands instead. Under **Layout** > **Waves**, change **Waveform colour** to **3 Band classic** for the look of version 0.7.12 and earlier, to **RGB** for one color per moment, with red for bass, green for mids, blue for treble and pale colors for a full mix, or to **Deck colour** for the deck’s own accent. If Rekordbox on this computer shows RGB waveforms, Selecta takes that over once, and your own choice here always wins after that. Rekordbox’s Blue opens as **3 Band**. The choice covers the deck waveforms; the track editor, Drop Preview and stage pictures always use **3 Band**. Match tracks to decks by the number and colored accent. Roll the wheel over a moving waveform for fine steps from a few beats to a whole track. The same controls are in the footer. Use [View](Display.md) to enlarge the text or open a locked headset display.
- The four split icons to the right of the search controls give you one pane, two side by side, two stacked or four in a grid. Each has its own playlist list on the left and tracks on the right. Shift-click a split icon to arrange panes. When shrinking, pick the panes to keep in order. When expanding, choose destinations for pane 1, then pane 2 if present. The last pick applies the layout. Escape cancels. Hidden panes keep their settings. Drag the bars to resize or double-click to balance. Each pane keeps its own folder, search, key, tempo tolerance, selection and sort order. Use the funnel for filters in a narrow pane. Choose **Local audio only** to hide missing, remote and download-only tracks. **Quality** uses the format and reported bitrate. Lossless files pass either minimum bitrate filter. Unknown means there is no usable bitrate or lossless format tag. The crossed-out funnel clears filters while keeping your search. The X clears only the search. The highlighted pane supplies the keyboard selection.
- Press **Ctrl+,** or open **File → Settings** or **Layout → All settings**. The same keys close Settings. The header shows playing decks, master peak and recording time. Type in **Search** (Ctrl+F) to find any setting, including layout switches. Press Escape to close the current dialog or **Back to mix** to return. **General** holds text size, key notation and updates. Turn **Ask before closing** back on there if you dismissed it. **Start in the tray with Windows** and **Keep in the tray when I close** are there too, both off by default. See [Keep Selecta in the tray](#keep-selecta-in-the-tray). Everything a normal set doesn't need is under **Advanced**. The room clock warning still appears when quitting would stop the mix for other DJs. **Decks** controls how tracks load.
- **Recording** shows space for the next recording. You can change the format or folder at any time. Changes apply to your next recording, and the open one stays where it is.
- Choose a display preset in the toolbar or **View** menu. **Keyboard & Mouse** keeps your existing layouts and adds volume buttons below each channel fader. They set that channel to 100% or 0% immediately. **Controller** shows the active pad mode and all eight pads on each deck. It hides the on-screen pitch faders. **Practice** shows shortcut hints, phrase markers and countdowns. Opening a recording temporarily switches to **Review** and closing it restores your previous preset. Each preset remembers its own Stacked, Split and Browse views.
- **Right-click** a section to customize it, or open **Layout**. Swap rows or sides, arrange the channels in numerical order, choose deck colors, change waveform detail, switch between knobs and sliders, or hide controls. **Split** puts moving waveforms inside each deck. **Browse** makes room for more tracks. Each view saves its own settings. **Reset** restores the current view. In Stacked view, drag either divider above or below the decks. The waveforms shrink as the library grows. Double-click the divider to reset. Use the lock next to **Layout** to protect every split and playlist width.

### Rearrange your workspace

In **Layout → Waves**, set **Waveform position** to **Below decks** to move the stacked waveforms under the controls. In **Mixer**, put the mixer between the decks or along either outside edge. In **Library**, dock the library above, below, left or right. Drag a divider to resize the neighboring sections. A side library moves below the decks when the window is too narrow. **Decks → Status bar** places the footer at the bottom or just below the header.

**Deck number** keeps decks in their usual places when you change controller assignments. **Follow controller** orders the assigned decks first. **Custom** lets you swap any two positions. You can give the waveform lanes and mixer channels separate orders. Your choices are saved per view. See [Assigning controller sides to decks](Controller-routing.md).

## Keep Selecta in the tray

With **Settings → General → Keep in the tray when I close** on, closing the window leaves an icon in the Windows tray. Sound and microphone, controllers, rooms, OBS audio and visuals, and agent control turn off until you open Selecta again. A recording stops and is saved, and loaded decks are cleared. Other apps can use your audio devices and controllers.

Click the icon, use the Start menu or follow a room link to open Selecta. Right-click the icon to quit. **Don't show this again** skips the question only when nothing is active. Selecta still asks if a deck is playing, a recording you started is running, a microphone or line input is on, you are in a room or OBS output is on, and asks again if one of these starts while the question is open. Turn **Ask before closing to the tray** back on in **General** to see it every time. **Start in the tray with Windows** opens only the tray icon, without sound. Your library is not available to your other computers from the tray. A waiting update installs the next time you open the window. Quit Selecta from the tray before running Setup, uninstalling or changing playlists with SelectaTool.

## Try a new pairing

In **Settings → Advanced**, click anywhere on the Discover or Drop Preview row to toggle it. Experiments start on in desktop testing builds. Candidates start off. These choices stay on this device. Discover also works in the browser.

1. With empty decks, **Recommended** suggests opening tracks from marked mixes, recorded doubles and recent music. Equally ranked tracks shuffle daily. Load a track to switch to musical matches. Choose **Discover** to favor new pairings. Narrow the results to a playlist or folder if you have a prep crate. Discover favors recent additions, recent releases and unfamiliar pairings while keeping some familiar picks. Hover over a symbol beside a track to see why it appeared.
2. On desktop, choose headphones or **Cue through speakers** in Audio. With the latter, anyone hearing that output hears the preview. The room, recording and Selecta OBS feed keep the master. OBS Desktop Audio may capture the local preview separately. Load your reference track, select a candidate in the library and open **Drop Preview**. The reference stays put as you move through the list. You can audition a pair even when every deck is occupied.
3. Choose the points on the two waveforms. Playback starts four beats before they meet by default. Change the lead-in or move either point to another phrase to try a different combination. Both waveforms show beat ticks, cues, phrase labels and shared Mark Mix diamonds. Under **Marked**, choose a pair of times to audition both saved points together. The diamond matches the color on the waveforms. Move **Blend** left for the reference or right for the candidate. Double-click it to center the preview without moving the live crossfader. Press **Esc** to return to your normal cue mix.
4. To bring the candidate into the set, play the reference, enable **Live load** and turn off **Auto Mix**. Choose a stopped destination and press **Load & align**. This starts a real deck. Check its fader first. If the reference point has passed, Selecta looks for a later phrase.

**Library enrichment** in **Settings → Advanced** uses local tags and linked catalogues. Energy estimates appear as waveforms load. In **Edit tags**, expand **Suggested details** to check the source and date. Your edits take priority. Turning off enrichment hides the suggestions without changing your files.

**Recommended** also looks two and three steps along saved mix connections. If a marked mix connects A with B and another connects B with C, C can appear for A. Follow the explanation on the suggestion to see how they connect. Direct pairings carry more weight.

## Use more decks

In **Layout → Decks**, choose 2, 4, 6 or 8. Four are visible by default. A loaded deck stays visible even if you select a smaller layout.

For a controller plus extra mouse or MIDI decks, enable **Settings → Advanced → Per-deck controls**. Auto switches a deck to compact controls when its fader, trim, EQ and tempo are mapped. Choose Full or Compact to override that choice. Changing the display leaves your mappings alone.

## Practice a double

1. Load two tracks at the same tempo. Mark the drop on each. Cue deck 1 thirty-two bars before its drop and deck 2 sixteen bars before its drop. Turn on **Decks → Double countdown**. If more than two decks are visible, choose **1 + 2** at the bottom.
2. Leave channel 1 up, channel 2 down and the crossfader centered. Turn **Low** on channel 2 down and press **J** to hear it in headphones. Separate cue needs a second output pair.
3. In manual mode, press **Record** to save the mix. Press **A** to start deck 1. Wait sixteen bars and press **L** to start deck 2.
4. When both drops land, press **M** to open channel 2 and **X** to swap the bass. Listen for eight bars. Close channel 2 for four bars and bring it back for four.
5. Open **Recordings → Finish & review**. For WAV only, choose **Finish & clip**. In manual mode, press **Stop** first, then choose **Review** in Recordings. If music is playing, choose **Stop and review** to pause it or **Keep mixing** to leave the decks running.

## Organize tracks with tags

Select one or more tracks, right-click and open **Tags**. Choose **New**, give the tag a name and color, and optionally pick a **Parent tag**. **Add DnB starter tags** creates DnB and six styles under it. A track can carry several tags. In a multi-selection a mixed mark means only some selected tracks have that tag. Leave it alone to preserve the existing differences.

Use **Filters → Tags** to find tracks in a group. A DnB filter includes its subgenres and matching imported genres. Your tags stay in your local library. They leave the original Genre field and files intact. In a browser the changes last for this visit.

## Load and mark tracks

For a one-time import, choose **Library → Import folder once** or **Library → Import folders & playlists**. Include subfolders, copy UTF-8 M3U and M3U8 playlists or keep imported tracks private. A playlist can reference music in the selected folders using relative or absolute paths. It stays independent of later changes to the original. You can close the import panel while it runs. Reopen it to check progress or stop before the collection changes.

**All tracks** groups known copies of a recording and favors a playable file. **Other copies** and the track editor let you compare versions, BPM and saved cues. Playlists keep their original file references. A grouping does not delete files, merge edits or change who can share them.

Local mono and stereo formats include AIFF (.aif and .aiff), supported AIFC, WAV, FLAC, MP3, AAC, M4A, ALAC, Ogg Vorbis, Opus and CAF. Other recognized extensions include .wave, .mp1, .mp2, .mpa, .m4b, .oga, .mka, .mkv, .webm and .mp4. The app uses a supported audio stream and ignores video. Codec, channel and container support can vary. Protected files are outside this build. AppleDouble sidecars beginning with `._` are skipped.

Search by title, artist or comment. Enter a target BPM to reveal the **±6%** menu. Choose an exact match, ±1% through ±6%, or **Custom**. Clearing the BPM hides the menu and keeps that pane’s range. A ring in the BPM column means the track waits to be analyzed, and it turns while Selecta works on that track. A track marked **Set grid** needs a tempo before it can match the filter. Click once to select. Double-click or Shift-click to load the next empty deck. If all visible decks are occupied, Smart deck loading first looks for one of your playing decks with its channel fader at zero. Otherwise it picks the stopped deck with the most time in the mix, breaking ties by age. It skips other DJs’ decks. A Smart deck loading double-click closes that deck’s channel fader. The controller fader takes over once you pull it to zero, and a mouse or keyboard move applies at once. Turn it off in **Settings → Decks** to limit double-click to empty decks and keep Shift-click for selection. Drag a track onto a deck, select a row and press the deck number, or use the row menu. A highlighted track is already loaded. Right-click any column heading to change the visible fields. A loaded deck shows the comment beside its artist, key and tempo when there is room. Hover over a shortened comment to read all of it. **Format** shows the codec with the bitrate, or with the sample rate and any bit depth above 16. **Color** shows the track color from Rekordbox, Serato, Traktor, VirtualDJ or Mixxx. Choose **Plays** and click its heading to sort by play count. Under **Settings → General**, change **Key notation** from Camelot to musical if you prefer **Am** to **8A**. Hover over a key for the other notation. On a playing deck, confirm the replacement directly on the deck.

To save a track while it plays, drag its title or the open part of its deck header to a playlist. Drop on the name to add it at the end, or between tracks at the bright line. You can do this directly on a linked Rekordbox playlist. A **+** beside the position marks your local additions. Rekordbox stays unchanged. Right-click one and choose **Remove local addition** to take it out.

Drag a personal playlist above or below another in the sidebar, or use **Move up** and **Move down** in its menu. Click **#** to restore playlist order, then drag a track between rows to move it. The numbers keep their original positions when you search or sort the playlist. Drag the right edge of a column heading to resize it. Double-click the edge to reset it. Right-click a track or playlist for actions. To hide the numbers in one pane, right-click a heading and clear **# Position**.

Drag a moving waveform to scratch in either direction. The spot you grab follows the pointer, and the music stops when the pointer stops. Release to land immediately. A playing deck resumes and a paused deck stays put. Clicking without dragging leaves the moving waveform alone. Drag on the narrow whole-track waveform to move through the track. A click snaps to a beat. Hold **Shift** for a free click.

Dragging a waveform never breaks Sync. Release it and the deck lands on the beat of the other synced decks. They keep playing uninterrupted, also when you drag the master. If no other synced deck can be heard, the master continues from where you dropped it and the silent ones line up to it.

For larger or smaller text, press **Ctrl +** or **Ctrl -**. **Ctrl 0** follows Windows again. The wheel over a waveform changes the number of beats you see.

### Set a downbeat reference

Choose **Edit track info…** in the library or **Grid** beside a deck’s BPM. Both open **Edit track**. When a track is already on one deck you can edit, the library action uses that deck. Otherwise the editor works on the local file without taking over a deck. It has its own cursor. Click the overview, zoom in, drag the waveform or select **Find playhead** when editing a deck. Click any clear downbeat and press **Downbeat here**. The grid extends in both directions. Bar 1 is the earliest downbeat in the file. **Start cue** and **Drop** set separate positions. **Snap to beat** helps when setting the cue or drop. Save the grid to keep the changes.

The grid assumes steady 4/4. Four beats make a bar. Phrases come from the **Phrase markers**. **Layout → Waves** can enlarge quieter waveforms. This leaves the audio level alone.

In **Settings → Library → BPM range for analysis**, choose a minimum and maximum for new grids. Selecta starts at 90 to 200 BPM, so it counts 87 as 174. Clear either field to remove that limit. Selecta halves or doubles a result to fit the range. If neither count fits, it keeps the nearer one. Changing the range leaves existing grids and playback alone.

On Windows, Selecta finds the missing key, BPM and grid of every track by itself, however you added it, also in a room and while you play. It works on one track at a time and waits when the sound needs the processor or memory is short. Existing keys, linked libraries and your own edits stay. An uncertain result is left blank and not tried again. A BPM tag helps choose the count when it agrees with the beat. A tag for another tempo than the music has is replaced. A track you load before that is measured on the way to the deck, for everybody in the room. Until its tempo is known the deck shows **–** instead of a BPM, without beat lines, and can’t use Sync or Master. For one track, try **Preview grid & markers** and compare a kick near the beginning with another near the end. **Undo preview** puts everything back as it was. Check the downbeat by ear, especially on half-time rhythms, intros without drums and tempo changes.

Switch between **Track info** and **Beatgrid** without losing your draft. **Markers** shows cues, loops and phrases. With pending edits, use **Save & open markers**. Track info changes stay in your Selecta library. Editing several rows still uses **Review tags**. Press **Space** or click **Preview** to listen from the cursor. Press **Space** again to pause there. This leaves the live deck alone. Use headphones with a separate output during playback, or listen through stereo when the desk is idle.

Open **Cues & loops** to edit saved cues. Your start cue is amber, memory cues start red, and the white marker follows your selection. Click the symbol beside a saved cue to change its color and icon in this copy. **Phrase markers** shows musical sections and their timing. When the bass comes in late, **Drop phrase** and **Bass** have their own rows. Select a time to inspect it. **Listen** starts a bar before it without moving the deck. Preview goes to separate headphones, or to the stereo output when the desk is idle. Choose **Save cue** on either row to keep that point as a memory cue. You can save both. Use **Layout → Waves → Phrase marker diamonds** to hide those marks.

Edits are identified by the entire file's SHA-256. Retagging can change the identity. Re-import moved files before replaying. The app leaves the music files untouched. Tracks decode into RAM before Play is available. Long files and recordings with many edits can need substantial memory. The limit is 90 minutes per edit at 48 kHz. A 68-minute file takes about 1.57 GB of decoded audio memory.

## Use a Selecta account on Windows

Open **Selecta account → Sign in to Selecta**. Check the code first, then choose **Copy + open Browser**. Paste the code and approve this computer. If the browser asks, allow it to open Selecta. You can also return to the running app yourself. You can keep using the decks and joining rooms without signing in.

Right-click a track or playlist and choose **Keep in my vault**. Review the files and sizes before you start. A playlist skips private tracks. To keep a private track on its own, select it individually and confirm **Keep this private track**. Files you get from **Vault** start private.

Open **Vault** in the library to browse all your Vault tracks, just the ones in the cloud, or tracks that are also on this computer. Choose **Get** to download a selection, or filter a view and check its file count and size before downloading the whole view. Dragging a cloud track onto a deck downloads and verifies it first. It loads paused.

Choose **Sync to Vault** to follow several playlists or your whole library. The first-launch prompt offers the same choice. Confirm the scope before uploads start. New eligible tracks and playlist changes then sync in the background. Private music and playlists, cues, notes and grids stay local. Deleting a local file keeps its Vault copy. **Pause** suspends automatic work. A running recording alone does not stop a transfer.

For a supported Vault copy, choose **Check release…** to review the search terms on the website. Check the version and credits against the linked sources. A similar title alone cannot identify a particular mix. Only save corrections you have checked.

**Sync** updates playlists you’ve chosen and brings your website playlists to this computer. It can upload new tracks added to a linked playlist and get missing files from your Vault. If someone edits the playlist during the sync, review the changes and sync again. Linked music libraries can supply a playlist but Selecta won’t rewrite the original.

**Friends** in your Selecta account uses the links from your website profile. Paste a friend’s link and choose **Add friend**, or copy your link for someone else. Once they accept, open **Shared playlists** beside their name.

To share one of your website playlists, open it and choose **Manage playlist access**. Choose a friend and **Share for viewing**. They can see track titles and order. They still need their own music. Remove access on that playlist to stop sharing it, even if you already removed the friend.

## Playlists and cues

Use **+** beside Playlists to make your own list. Open the menu on a track to add it. You can work entirely from local files.

With 13 playlists or more, **Search playlists** stays at the top of the list. With fewer, use the search icon beside Playlists. Type part of a playlist, folder or DJ name. Matches keep their folders, and those shared in a room stay under their DJ. **↑** and **↓** choose a match, **Enter** opens it and **Escape** clears the search. Nothing you type there reaches the decks. The pictures above it scroll to a source. Point at one for its name.

Drag audio files from File Explorer to a playlist name to append them. Drop between tracks to insert them in that order. On a linked playlist, the additions stay in Selecta. Drop on a deck or its upper waveform to load the first playable track, paused. Selecta imports the other tracks too. A protected deck keeps playing. Drop elsewhere to add files to **All tracks** without loading a deck.

Selecta reads the files where they are. Moving them later can break the link. Drop up to 512 files at once or use **Add music folder** for a folder.

Open **Library → Rekordbox** to choose a different local database or XML file, pause automatic checks or refresh the linked collection. The link is one-way. Edits made under **Edit track** keep the fields you changed. Tempo and the downbeat reference stay together as one grid. A starting cue is separate from pad assignments. On the same pad your cue takes priority. Remove it to reveal the imported cue. Hide an imported cue here and restore it later from the cue list. Make a local copy of a playlist to keep its order independent of refreshes. [Read about refresh and missing tracks](Rekordbox.md).

Open **Library → Music libraries** or **Settings → Library → Rekordbox and Serato**. Selecta checks common locations at startup and reopens one saved link per source. While the decks are idle and Selecta is visible, it checks linked libraries for changes about once a minute. Close the source app before refreshing a database. Serato can stay open. If a refresh fails, Selecta keeps the last good import. Removing a link stops automatic discovery for that app until you link it again.

- Serato 4 and 5 are found automatically, with the songs and crates on every drive. So are the older `_Serato_` folders in your Music folder and at the top of each connected drive. If nothing appears, press **Find my crates**. Selecta brings over crates inside crates in your order, tags, comments, key, dates and play counts, and each played set under **History**. Hot cues keep their pads, names and the nearest of Selecta’s eight cue colors. They come with saved loops and the beat grid when you load an MP3, M4A, FLAC, WAV or AIFF file. A smart crate arrives as the songs Serato last saved in it, marked **(smart crate)**. Selecta doesn’t apply its rules, so open Serato to update it. A song with a changing tempo gets the tempo of its longest steady part, so check its grid before mixing. On some MP3 files Serato’s cues and grid can sit up to about 50 ms late. Check them by ear and move the grid if needed. Cues in Ogg files, Flips, gain and streaming songs don’t come over. A streaming song stays in its crate but can’t be played. Selecta never changes the Serato library or your music files.
- For a Serato backup, open **Choose location**, check **Music is on another drive**, and choose the `_Serato_` folder, then the folder that holds the original directory tree. You can also choose one crate, `database V2` or `master.sqlite`.
- VirtualDJ is found automatically, with the songs and lists it keeps in a `VirtualDJ` folder on each connected drive. You can also choose a `database.xml`. A copy or backup is read alone, with the `MyLists`, `My Lists`, `Folders` or older `Playlists` folder next to it. Selecta brings over tags, comments, key, stars, dates, cues on pads 1–16, memory cues, saved loops, folders and lists in your order. A song with a changing tempo gets one steady grid, so check it before mixing. Loops saved in beats keep their length. Filter lists, history, cue colors, volume settings and streaming songs don’t come over. A streaming song stays in its list but can’t be played. A list can only play audio found in the database.
- For Traktor Pro, choose `collection.nml`. If several versions are installed, Selecta looks for the most recently modified collection. Cues, loops and grid markers are imported.
- For Engine DJ, choose `Engine Library/Database2/m.db`. For Rekordbox USB, choose `PIONEER/rekordbox/export.pdb` or a plain SQLite `exportLibrary.db`. For encrypted OneLibrary exports use the classic Device Library or export XML from Rekordbox. Engine and USB imports currently read playlists and track metadata without performance cues or grids. Choose the file manually if several removable libraries are connected or Windows treats the drive as a fixed disk.
- For Mixxx, choose `mixxxdb.sqlite`. Cues and loops are supported. Mixxx binary grids are skipped.
- For djay Pro, choose a recent `MediaLibrary.db` or an exported playlist CSV. Older records and tracks referenced only by a macOS bookmark may be unavailable.
- For Apple Music, iTunes and MusicBee, choose an iTunes-compatible XML export. Export again to include later changes. For MediaMonkey choose `MM5.DB` or `MM.DB`. You can also import M3U or M3U8 files with **Import folders & playlists**.
- Use **Refresh** to check immediately. Missing files stay in place. **Copy to my playlists** keeps playable entries and repeats. **Change library → Remove link** leaves your own playlists and original files alone.

If a second drive holds a damaged Serato or VirtualDJ library, the rest still opens. An empty list such as **Serato on E:\ (could not be read)** names the drive. Open that drive in Serato or VirtualDJ, let it save, then press **Refresh**.

A private playlist stays private while Selecta can't read it, and so do the tracks it held. The same goes for songs on a drive that isn't connected. If you took a track out of a private playlist in the meantime, it opens again after a refresh that reads the whole library. A song you deleted from the other app stays private here until you choose **Remove track lock**.

What comes over from each app:

| | Rekordbox | Serato | VirtualDJ |
| --- | --- | --- | --- |
| Playlists and folders, in your order | Yes | Yes, as crates | Yes |
| Smart or filter lists | The songs Rekordbox saved | The songs Serato last saved | No, counted as skipped |
| Played sets | No | Yes, under **History** | No |
| Title, artist, album, genre, key, comments | Yes | Yes | Yes |
| Stars | Yes | Serato 4 and 5 only | Yes |
| Play count and date added | Yes | Yes | Yes |
| Last played | No | No | Yes |
| Song color | No | Yes | No |
| Hot cues | Pads 1–8 | Pads 1–8 | Pads 1–16 |
| Cue names | Yes | Yes | Yes |
| Cue colors | No | The nearest of eight | No |
| Memory cues | Yes | Serato has none | Yes |
| Saved loops | Yes | Yes | Yes |
| Beat grid | One steady tempo | One steady tempo | One steady tempo |
| Songs on several drives | Yes | Yes | Yes |
| Streaming songs | Listed. A Beatport song can use your own copy | Listed, can’t be played | Listed, can’t be played |
| Volume settings | No | No | No |
| Changes sent back | Never | Never | Never |

Serato support was checked with public sample files from real libraries and with test libraries. VirtualDJ support was checked with test libraries and an empty real one. Neither has been checked yet with a DJ’s full library, so look over a few crates, cues and grids before a set.

A track gets an exact audio identity when used. On the same edit your own cues win, followed by Rekordbox and then the other linked libraries in source order. You can hide an imported cue to use one beneath it. Selecta plays a straight grid. Dynamic filters and online-only songs need the source app.

### Play from your other computer

Link two of your own Windows computers once. Then each can browse the other’s library and playlists and load a track from them. It plays after a few seconds, while Selecta copies the original file, checks it and adds it to this library with its cues, loops and grid. The finished copy takes over under a playing deck without a change in the sound.

1. On both computers, open **Settings → Library → My computers** and choose **Link a computer**. Each shows a six-character code that works once, for five minutes. **Copy code** copies it.
2. Type or paste the code of one computer into the other and choose **Link**. Either way around works, and so do small letters, spaces and dashes. Three wrong codes end a code. Choose **New code** for another.
3. On the computer whose code you typed, check the name and choose **Allow**.

Each computer now appears by name in the sidebar of the other, with **All tracks** and its playlists in their folders and order. Search, filter and sort it like any list, then double-click a track, press a deck number or drag it to a stopped deck. You can play while the file copies, including in a room. The overview shows the parts ready to play. Jump to another part and Selecta brings it first. In a room, the jump waits for the other DJs too. Eject the deck to stop a copy. The part that arrived stays, so loading the track again continues from there.

To keep a playlist of the other computer, right-click it and choose **Copy to My playlists**, or drag it beside your own playlists. Drag it onto one of them to add its tracks there. Single tracks can be dragged the same way. A track you already have goes in as your own file. The others show the sign for missing audio, and each is copied the first time you load it. Later changes to the original don't reach your copy. If you remove the link, tracks you never loaded can't be copied any more.

- Keep Selecta's window open on both. The tray icon alone doesn't answer. A computer that closes Selecta shows as **Offline** within seconds. One that falls asleep or loses its network does too while you see its list or play one of its tracks, otherwise when you go to it. You still see its last list, and tracks you copied earlier still load. If it goes away while a deck plays one of its tracks, the deck plays on as far as the track is here, and Selecta says how long that is. The copy goes on when the computer is back.
- Greyed-out tracks are streaming-only or missing there. Private tracks and playlists aren't listed, nor are playlists without a track to offer. The line above the list counts them. A private file stays private after its tags change. An identical copy that only Rekordbox lists, in another folder, can still show its title. It can't be loaded.
- Cues and grids already on this computer win over the ones from the other. If a track here has only one of the two, loading it from the other computer's list adds the other. Later edits stay on the computer where you make them.
- In a B2B room a copy loads like your other tracks. Lock it here to have Selecta ask first.
- The upload speed of the computer that sends the file usually sets the copy time. A deck needs about 3 Mbit/s to play a track before its copy is done. A 10 MB file takes about 8 seconds at 10 Mbit/s and a 50 MB file about 40 seconds.
- While either computer plays, records or is in a room, files are copied at up to 1 MB a second. What a deck plays next has no limit. Lists refresh when the other computer comes online and when you go to it in the sidebar, but not on their own during a set. Choose **Refresh** when you want a new one.
- Copies stay in **Computer audio** in the Data folder. The list covers Selecta's own library, linked libraries such as Rekordbox, Serato and VirtualDJ, and their playlists. One file can be up to 4 GB. A copy needs its own size plus about 1.1 GB free, so a recording keeps its space.

Choose **Remove…** beside a computer to end the link on both. If the other one is off, its entry goes when both are next open. Copied tracks stay.

### Play your desktop music in a browser

Keep Selecta open on your computer. You can browse from a different device without a Vault account.

1. On the desktop, open **Settings → Library → My computers** and choose **Allow browser once**.
2. In the web app, choose **Library → My computer**. Enter the six-character code within five minutes and choose **Connect**.
3. Compare the browser name on both screens. If the names match, choose **Allow once** on the desktop.
4. Search by title, artist or key. **Add** puts a track in the browser library for this visit. **Load A** and **Load B** put it on the named deck if it is empty. A WAV, FLAC or MP3 up to 128 MB downloads and is checked before playing.

Your playlists and notes stay on the desktop. Private tracks cannot be downloaded. New browser selections start private. In a room, choose the track in the library and confirm before sharing it. A room invitation gives nobody access to your computer.

**Hide** keeps the connection open. To end it, choose **Disconnect** in the browser, close the tab, or choose **Stop access** on the desktop. A loaded deck can keep playing. The connection also ends after 30 minutes without a request or eight hours in total. Reconnecting needs a new code.

### Beat jump and performance pads

**Beat jump** starts with −1, +1, −4 and +4 beats across the top. The bottom row uses 16 and 64 beats. Change any slot with the settings icon in the pad bank. On the keyboard, tab into the bank and use the arrows to move between pads. Press Enter or Space to play the selected pad. **Hot cue** stores a position on an empty pad. Press a filled pad to play from the saved point. Hold **Shift** to recall it without starting a paused deck. **Loop** uses the length printed on the pad. Beat jump and loop keep a paused deck paused. The page number switches between two sets of eight. Open **…** for Pad FX, Keyboard and Key Shift. Holding Keyboard can preview a paused track. Choose **Sampler** to play the 16 built-in hits or [cut your own](Library-and-pads.md#cut-a-sample) from a file or a deck. The [pad table](DDJ-FLX10.md#eight-pads-and-two-pages) covers every mode.

## Keyboard and mixer

Open **Settings → General → Keyboard shortcuts**, or press **?** and choose **Edit shortcuts**. Search for an action, click its current key and press the new one. Escape cancels capture. Clear an assignment to reuse that key elsewhere, or reset the row to its default. The reference and the menu hints follow your choices.

A left or right deck key also controls the higher pairs. Use **Shift** for decks 3 and 4, **Ctrl+Alt** for 5 and 6, and **Ctrl+Alt+Shift** for 7 and 8. The deck needs to be visible. The table below uses the default keys.

**Room chat** starts on F8. **Audience mic** starts unassigned. Pick your audience microphone in Audio first. Choose **Hold** for as long as the key is down or **Toggle** to switch with each press. A hold that put your voice on air ends if the window loses focus. The audience hears the live mic and the recording includes it. Voice chat stays private to the DJs.

The tempo fader starts at **±6%**. Use the menu above it for **±10%**, **±12%**, **±16%** or **±100%**. At −100% the track holds its position in silence. Raise the fader to keep playing or go all the way to +100% for double speed. A synced deck follows its master through the stop and restart. If the next beat is more than four seconds away, Quantize leaves the press unqueued. Raise the tempo or turn off Quantize, then press again.

Hold **Shift** as you begin to drag for finer tempo steps. Double-click the rail to center it. Each channel’s headphone button sits beside its number. The channel meter works with the fader closed. The bar shows average level over roughly 80 ms and the line follows peaks. Each channel meter runs from −45 to +3 dBFS. A loud master at unity trim fills it into the yellow with its peak line just turning orange. The bar reaches red only with boost, and a red line marks peaks above digital full scale after trim and EQ. The center meter shows the actual master output with the same held peak line, red at full scale. See [keeping the mix in time](Performance.md) for device rates and rehearsal checks.

| Action | Deck 1 | Deck 2 | Deck 3 | Deck 4 |
| --- | --- | --- | --- | --- |
| Load selected row | 1 | 2 | 3 | 4 |
| Play or pause | A | L | Shift+A | Shift+L |
| Hold from cue, release to return | S | K | Shift+S | Shift+K |
| Headphone cue | D | J | Shift+D | Shift+J |
| Loop four bars or exit | Q | O | Shift+Q | Shift+O |
| Jump back / ahead eight bars | E / W | U / I | Shift+E / Shift+W | Shift+U / Shift+I |
| Close or open the channel | Z | M | Shift+Z | Shift+M |
| Nudge back / ahead | C / V | B / N | Shift+C / Shift+V | Shift+B / Shift+N |

**Ctrl+K** searches tracks, playlists and settings. Type a few letters, choose a row with the **up and down arrows** and press **Enter**. A track loads. A playlist opens in the highlighted pane. A setting opens where you can change it. The **left and right arrows** switch between **All**, **Tracks**, **Playlists** and **Settings**. Hold **Ctrl** with them, or press **Home** or **End**, to move inside your text. **Alt+1** through **Alt+8** load the selected track to a visible deck while this search is open.

The playlist tree shows your own playlists, each person sharing in the room, Rekordbox, Beatport, your other libraries and computers, and folders. Each source has a heading that stays in view while you scroll its playlists. Click the heading to fold or unfold that source. Each pane remembers its folds. Search includes folded sources and shows the source of each match.

The row above the list highlights the source in view. Click a picture to scroll to its source. Use **+3** to see three more sources, or press the **left and right arrows** on the row or in the empty playlist search.

On a controller, press the browse knob on a source or folder to open or close it. **Back** moves from tracks to playlists and then to panes if you have more than one. To choose between sources with the knob, turn on **Settings → Advanced → Controller Back selects playlist sources**. Back then stops on the source row before panes. Turn to a source and press to browse its playlists.

**F** searches the highlighted pane. **Alt+1** through **Alt+4** select a visible pane. Use the arrows to choose a row, then **Enter** or **Esc** to leave search. **?** opens the shortcuts. **[** and **]** move the crossfader. **L** and **R** above it assign channels to either side. **THR** bypasses it. **X** trades the lows of the chosen pair, or toggles your own low when a friend controls the other deck.

- **Muted by crossfader** appears on a playing deck when its fader is up but the crossfader has been closed on its side for two seconds. Click it to center the crossfader. In a room this moves the shared crossfader. **Muted by trim** and **Muted by master** work the same way and restore the usual level. The notice is solid when no deck can be heard and outlined when another deck is playing. It stays away while you cue that deck in headphones and another deck is playing. On narrower decks the outlined notice shortens to **Muted**, so the drop countdown stays. The solid notice takes that space instead.
- Click the small overview within 8 pixels of a visible cue or drop to land on it. Otherwise the usual beat snapping applies. Hold **Shift** for a free click. On the moving waveform, click the marker flag at the top or bottom to seek. Drag right to rewind on the moving waveform. Releasing the pointer finishes the full drag even when the preview could not keep up. Sync still follows the beat, and Slip returns to the running position.
- To show **Cue** above Play, choose **Wide Play and compact Cue** or **Traditional rings** under **Layout → Play and Cue**. Hold it on a paused deck to play from the saved cue. Release to stop and return there. For private preview, close the channel fader and select its headphone button.
- The deck's **left and right arrows** and controller **CALL** buttons step through all markers by default. They include the start cue, saved drop, memory cues, hot cues, saved loops, auto cue diamonds, delayed bass entries, section starts and notes. Choose the stops under **Settings → Decks**. A dedicated hot cue step still visits only pads. Open **Layout → Decks → Jump shortcuts** to move or hide the controls.
- **In** marks the loop start with an amber flag. With a beat grid, **In** and **Out** snap to the nearest beat, with at least one beat between them. Use the loop pads for shorter loops. Use **½** or **2×** to change its length. The middle button exits the loop. Without a grid, on a synced deck or a deck that others follow, **Out** rounds the loop to the nearest pad length that fits in the track (1/16 to 128 beats). Leaving any loop puts a synced deck back on the master's beat.
- **Live load** beside **Mark mix** starts on and remembers your choice. While the master plays, loading a track can start it immediately in sync. Dragging a track or pressing a deck number keeps the existing fader level, so lower the fader first for a silent entry. A double-click with Smart deck loading lowers the fader to zero only if playback starts automatically. Selecta tries a saved mix first. Otherwise the new drop lands on the coming drop of a playing deck, on the next phrase of a running drop, or on where that drop ends. Choose **At drop** for the normal match or **1 phrase early** to line up the start of the incoming track’s preceding phrase with the playing deck’s phrase. If there is too little music before the drop, Selecta tries the drop itself. The tempo master still sets the speed. Other decks must agree with its tempo and beat phase. A deck with a closed fader only counts when no open deck fits. Without a safe match the track stays paused and a message says why. Hold **Alt** while dropping to load without starting.
- Press **Align** beside the memory cue arrows on a deck you control, solo or in a room. Likely matches are highlighted. Click an upcoming cue on either waveform to anchor it, then click a cue on another deck. The second deck moves immediately, even if it is the tempo master. The master assignment stays the same. Click another cue on the first deck to change the anchor or press **Escape** to cancel. The second deck plays or pauses to match the first. With Sync on, Align and Smart Snap use the nearest matching beat even if a cue is slightly off. Saved cues stay where you put them. With Sync off on both decks, Align matches the exact cues. Exit loops before aligning. For automatic alignment, press **Smart Snap** above Play (beside Align in other layouts) on the deck you want to move. It compares upcoming cues across playing decks that agree with the master’s tempo and beat phase. A newly loaded track can still use the cue it is parked on.
- **Master** on a deck chooses the tempo source. The first loaded track gets it. When its channel closes or it stops, another playing deck with an open channel can take over. A headphone-only preview does not take over. The room leader still keeps time for the room.
- **Sync** follows the master. Both tracks need a beat grid. If one is missing, set a downbeat reference in **Edit track** and save. The two tempos can be any distance apart, whatever the tempo fader’s range. A track within 10% of half or double the master’s tempo keeps its own count: 87 BPM under 174 plays at 87, and its beats fall on every second beat of the master. 105 BPM under 174 goes up to 174. To have it follow at half instead, bring it near 87 with the tempo fader before you press Sync. Arm Sync on the master itself if you want that deck to follow when you switch masters. Open the arrow beside Sync to follow a different independent deck. A paused deck stays at its cue. Play on a follower lines it up with the nearest beat of the master, usually moving it by at most half a beat. At a track boundary it takes the nearest beat that fits. Restarting at zero releases Sync if the first sample falls off beat. The follower’s tempo fader and range are parked while it follows. They leave the shared BPM alone. Turning Sync off keeps the playing tempo and the fader’s range. The tempo waits until you move the fader to the amber mark. If it lies beyond the range, there is no mark and the fader moves the tempo up or down from where it is. The second fader mark shows the physical controller position. With Catch, move it to the marked tempo or the on-screen fader to take over.
- **Move a synced deck by hand** and only that deck leaves the beat. Turn the rim or the top by 3 degrees, hold the top for 150 ms, or press a nudge key. The deck stays where you put it with its tempo still matched. Its Sync button shows a dashed border and blinks on the controller. Press Sync once to drop it back on the beat. A master moved this way stays master and keeps setting the tempo, while the other decks keep the beat they were on. A deck you bring in joins them. Press **Master** on it to make its position the beat for all. When no other synced deck can be heard, the master’s position is the beat. Small rim turns have another 100 ms to add up before the deck snaps back. To release Sync completely on a turn, enable **Turn off Sync when I turn the jog wheel** in **Settings → Decks**. Touch alone does not switch Sync off.
- **Key Lock** holds pitch while you move the tempo. Large shifts can still change the sound. The **0%** button centers and locks the tempo fader until you release it. A synced follower stays with the master.
- When you load onto a playing deck, the current track keeps playing until you confirm on the deck. **Load** keeps the fader level. **Mute & load** sets it to zero. Both leave the new track paused. Press **Escape** or wait ten seconds to cancel.
- In solo mode, **Eject** clears a paused deck immediately. For a playing deck, choose **Stop & eject** or **Cancel**. You can skip confirmation under **Settings → Advanced**. In a room, you can eject a paused deck that you hold. The room must run on a computer with this version or later.
- Under **Settings → Decks**, choose **Sync on load** and **Key lock on load** independently. **Remember each deck** keeps the last switches, pad page and crossfader side for each deck. The next session still opens with empty decks and no master.
- **Nudge** keys move 4% of a beat per press. The tempo stays the same.

Hold still over a control for help. Pressing it dismisses the hint. Use **Layout → Mixer → Always show names and values** for fixed readouts. Adjust knobs by dragging or pressing arrow keys. Hold Shift for fine changes. Double-click a knob or slider to reset it. A loop that prevents reaching a drop suspends its countdown.

**Quantize is off by default.** You choose when to press Play. To have a deck wait for a beat, show **Quantize** under **Layout** > **Decks** and turn it on for that deck. For example, while deck 1 is playing, press Play on deck 2 during beat 4 to start on beat 1. A playing tempo master supplies the grid when available. Pause, the fader keys and X follow the same rule. With Sync on, Play lines the deck up with the master even with Quantize off. In a shared set, leave time for your press to reach the other computer. A late press can land a beat later. Hold Cue and continuous faders stay direct. The controller's Quantize button uses that same per-deck switch for Play and Pause.

## Let an agent help

With **Settings → Privacy → Agent control** on **Full**, an agent on this computer can also import a playlist file, edit your playlists, start and finish a recording, eject a deck, answer an open dialog, turn the OBS audio feed on or off and quit Selecta. It must confirm before anything is deleted or cut off. [See every command](Agent-control.md).

## Stream to VRCDN

In **Visuals → VRCDN**, save a named profile with your stream key, picture and video quality. Select the profile, check your live picture and master mix, then choose **Go live…** to review and confirm. Choose **Stop VRCDN** to end the stream.

**Also send via Spout** lets OBS receive the picture at the same time. You can also use OBS on its own. See [Stage](Stage.md#stream-to-vrcdn) for audio routing, rates and stream health.

## OBS layers

In the visual layout editor, use **Add layer** on a single-screen layout. **Logo** places a transparent image. **3D logo** uses the local chrome mesh and artwork when installed. It reflects the layers behind it, so put footage first. Drag a layer to position it, resize it, or use **Forward** and **Backward** to change the order.

**Waveform** follows the loudest deck by default. **Track** shows its art and title after it has been heard. Private tracks stay hidden. Choose a specific deck to keep a layer fixed to it. Use **Alpha mask** with a transparent PNG or WebP. Stack effects in the order you want them applied, then use **Take** to put the preview on your live outputs.

## Mark a mix

Click **Mark mix** while tracks are playing. Selecta links the last cue on each playing deck, including muted decks. If there is no earlier cue, it marks the start. Load those tracks together to see matching diamonds on their waveforms. Smart Snap favors nearby cues you marked together. You can also click near an earlier match in the deck overview to jump back into that mix. Shift-click to seek freely. Cue names and colors stay intact. Marks stay on this device.

Right-click one or more tracks and choose **Review tags**. Check the proposed title and artist against the original. Selecta uses repeated credits, filenames and existing metadata. It can suggest Jump Up, Liquid, Dancefloor or Neurofunk when the tags support it. Add your own genres separated by semicolons.

Choose **Analyze waveform** to estimate energy from 1 to 5 for the current track. Adjust the rating by ear or leave it unrated. **Save & next** accepts one track at a time. **Skip** leaves it alone. Reopen **Review tags** and choose **Restore original** to remove saved edits. These changes stay in Selecta on this device. Clearing local app or browser data removes them. Use **Filters** to find tracks by energy or genre.

**Recommended** favors combinations you marked and considers the master key, tempo, artist and genre. Hover over a title to see why it came up. If two tracks have each worked with at least two of the same partners, Selecta gives that pairing a smaller boost. Marking the same pair repeatedly counts once.

Use **Filters** to narrow the list by genre, date, key or tempo.

To save a track, right-click its deck title, choose **Add to playlists**, then search or pin a playlist. **Other copies** lists alternate files hidden from **All tracks**. Original files and playlist entries stay where they are.

Track titles turn red once you play them through the master. **Recommended** skips those tracks. Choose **Library → Start new history** to clear the red marks and include those tracks again. Playback continues, and your DJ play counts, recordings and marked mixes stay intact. A marked mix keeps its color while its matching points are visible.

In **Filters**, choose **Date added** or **Release date** and a time range. **Release or added** uses the date added only when the full release date is missing. These filters also work in **Recommended**.

For a delayed drop, name a memory or hot cue **Drop** at the phrase start and another **Bass** where the bass lands. Smart Snap favors matching delays, including fractional beats. Recommended gives a boost to tracks within 6% of the master tempo with the same delay. Selecta also remembers delays found during solo analysis on this device.

Right-click one or more tracks and choose **Add to queue**. Open **Play queue** in Playlists and drag tracks into order. **Load next** uses the first track in queue order, even when you filter or sort the view. Hover to check the title. **Live load** also applies to **Load next**. The track leaves the queue once the deck confirms the load.

For hands-free playback in solo mode, enable Smart Load, center the crossfader, start one track and leave a deck empty. Click **Auto Mix** in the bottom bar. Selecta preloads the first queued track, starts it muted and crossfades over the final eight seconds. Each successful transition removes one track and frees the outgoing deck for the next load. **Stop Auto Mix** leaves both faders and playback where they are. Take over manually if you change the queue head or interrupt a fade.

## Master and headphone sound

New profiles and new rooms start with **3 bands**. On the Master spectrum, teal shows lift above the curve and orange shows compression and limiting below it. The table gives the readings in dB.

Open **Audio → Master EQ**, or click **Master** in the center of the mixer, for the spectrum, three-band or eight-point EQ, compressor, upward compression and peak limiter. Switch to **Speakers & headphones** to adjust the private EQ. A deck’s **Master** button controls timing. The amber meter shows how much gain is being removed. If it stays high throughout a double, lower channel trim or the master level. See [what the meters measure](Performance.md).

The compressor starts on in new profiles. Existing settings are preserved. Lower its threshold to compress more often. A higher ratio reduces loud passages more. Attack and release control how quickly the gain changes. Makeup gain raises the level again before limiting. The stereo limiter starts with a ceiling of −1.5 dBFS. It limits digital samples. Leave extra headroom if you will encode or resample the output. New profiles also take 5 dB of **Headroom** off the summed mix before the master chain and the booth output, and turn on **Soft clip**. Soft clip lets the limiter react over about 2 ms instead of instantly, then rounds off brief peaks above a knee 1.5 dB under the ceiling. Single-sample peaks no longer duck the whole mix. Set Headroom to 0 and turn Soft clip off for the previous behavior.

**Auto gain** starts on and needs **Peak limiter**. The meter starts at zero. Left means a cut, right means a lift. On the master strip, cuts go down and boosts go up. Those bars also include the compressor and limiter.

When loud tracks overlap, Auto gain cuts up to 12 dB from master and booth. An existing cut can hold through a breakdown for up to 20 seconds. Once three seconds of music have played, slow lift follows the average level without a fixed wait after loud passages. It rises at 0.5 dB per second, up to 6 dB by default. In **Audio outputs → Master EQ** (or **Settings → Audio → Master EQ and dynamics**), adjust **Max boost** from 0 to 12 dB. Zero keeps cuts active. Double-click the slider to restore 6 dB. Silence and isolated hits cannot start a lift. **Upward compression** starts on alongside Auto gain. It adds up to 2 dB below -36 dBFS at a 1.5:1 ratio. Auto gain uses the lift limit first. Upward compression can use the remaining amount. Its Boost meter shows that extra gain. The Auto gain meter explains when it is measuring, lifting or protecting peaks.

Click **Phones** to adjust lows, mids and highs for your headphones. This affects only your monitor mix. Master processing changes what reaches the WAV and, in a room, the mix everyone hears.

## The fifth knob

From top to bottom, each channel has a bronze **Trim** knob, three dark EQ knobs (**H** high, **M** mid, **L** low) and a silver **Color** knob (**FX**). Each pair shares one set of labels. Point at any knob or tab to it to read the full name and setting. Under **Layout** > **Mixer** > **Channel labels**, pick **Between channels**, **On hover or focus** or **Every channel**. The same choices work for sliders.

Open **FX** beside the crossfader. Hover over an effect or use the arrow keys to see what turning the knob in each direction does. Click or press Enter to select it. Escape closes the picker without changing the sound. The selection applies to every channel FX knob. Turn only the channels you want to hear. Center passes the original sound. Double-click a knob to center it, or select **Off** to bypass them all. During a shared set the selector waits for a friend to center any active Color control on their playing decks.

| FX | Left of center | Right of center |
| --- | --- | --- |
| Filter | Keep lows | Keep highs |
| Space | Dark room | Bright room |
| Dub Echo | Dark, dotted repeats | Brighter half-beat repeats |
| Crush | Fewer bits | Lower sample rate |
| Pitch | Down as much as an octave | Up as much as an octave |
| Noise | Dark noise | Bright noise |

The effect follows the EQ. You can preview it privately with the fader closed. **Pitch** changes the sound while the beat counter continues at the same speed. See **Layout** > **Mixer** to switch to sliders, hide controls or keep readouts visible.

**Beat FX** beside the crossfader opens a second, independent effect. Select a channel, the master, the sampler or an assigned mic. Set the beat length and depth, then click the **Off** button to switch it on. Click again to bypass. The **Pads & FX** filter under Moves helps find these changes during review.

## Parts and layers

Use **Instant** for live separation. Each desktop [prepares Studio stems](Library-and-pads.md#prepare-parts) near the playhead. The pink line on the overview, the moving waveform and the parts panel marks likely vocals. Green on the overview shows which sections are prepared. An unprepared section can still contain vocals. In solo practice you can use each finished section immediately. In rooms everyone switches together once the results match.

Use the three part icons in a loaded deck’s title bar for drums, vocal and instruments. Open their arrow for more controls. **Part EQ** gives the three EQ knobs a new job. From top to bottom they set vocal, combined instrument and bass, and drum levels. **Beat FX > Deck FX** lets you choose which parts receive deck effects. These are local estimates, so listen for bleed.

Choose a destination under **Move a part to**, then choose the part. Check the receiving fader first. A playing part stays in time on the new deck. **Dual control** links the two layers on one side (1 and 3 or 2 and 4) for transport, jump and jog moves.

## Outputs and MIDI

For a local [OBS Media Source](Performance.md#send-the-master-to-obs-on-this-pc), open **Audio → OBS**. Headphone cue stays private.


### Run visuals during a set

1. Open **Visuals** next to the display presets. Choose **Full frame** for one screen or **Orbit** under **BITRATE** for the packed 1920 × 1080 feed. Turn on **ADVANCED UV** in Orbit.
2. Click the tile of a visual. It is live at once. The **Director** then changes it to suit the music every **8**, **16**, **32** or **64** bars. With **Off** your visual stays. The switch on a tile says whether the Director may choose it. **Intensity** sets how hard it hits.
3. For your own footage, choose **Import media** for a muted WebM loop, PNG or WebP. Select a surface group on Orbit and click a thumbnail to show it, with a **Cut** or a **Fade**. **Layouts** has the layout files of the venue.
4. In OBS, turn on **Tools → WebSocket Server Settings → Enable WebSocket server**. In **Visuals → OBS**, choose **Add to OBS**. **Output** there says who draws the picture: [Selecta through Spout, or OBS from a web page](Stage.md#spout-or-web-page). **Add to OBS** adds a scene with the picture and the sound. From then on the button is **Repair**: it sets Selecta’s own scene and sources right again, whatever they had. Everything else in OBS stays, and so do the place, size, filters and order you gave them. A source you rename is yours from then on, and Selecta adds its own again. Switch to the scene yourself. While you stream, the picture can go away for a moment. Avoid capturing the master again through desktop audio. Start and stop the OBS stream in OBS. While OBS is connected, this panel shows live time, bitrate and dropped frames. If the stream drops frames, reconnects or stops, a warning appears at the bottom of the decks and in Visuals. A stopped stream stays marked until you dismiss it. **Dropped** counts frames OBS could not send over the network. Check your streaming service to see what viewers get.
5. **Layout** edits in private. **Preview** shows it until you press **Take**. Select a screen, move or resize it, and use the test pattern to check orientation. **Save draft** keeps edits private. The last Take for each venue returns separately after restart.
6. **Auto** changes the clips of the open bank. Add at least two clips. Tag clips for builds, drops or breakdowns. Auto follows the track’s phrases when the playing deck has a reliable grid. Manual selection pauses Auto. **Back to decks** keeps the show running.
7. **Limit flashing**, under **Settings → General → Accessibility**, allows at most three large flashes a second. It is off until you turn it on.

In Stacked view, use the switch beside **Mark mix**. **Bars** shows the master spectrum next to the waveforms. **Visuals** shows the live picture before any overlays OBS adds. **Off** returns the width to the waveforms. The monitor starts on the right and can move to the left. Showing it does not start a broadcast.

To watch the live picture while mixing, choose **Monitor left** or **Monitor right** in Visuals, click a tile and return to Stacked. Hover over the monitor to swap sides or hide it. This shows the Selecta picture before OBS adds its own sources. With **Spout** it is the same picture OBS gets. Window capture can slow the interface and is omitted from the monitor to avoid capturing itself.

Selecta connects by itself whenever OBS is open. It reads the port and password from OBS’s own settings each time and keeps no copy. For a portable OBS, or one started with another password, enter them in **Visuals → OBS**. Selecta remembers those until it closes. OBS has to run on this computer. The first connection turns the outputs you added to that scene collection back on. After an upgrade Selecta updates its picture in OBS by itself if OBS is idle. If OBS is live, choose **Repair** when it suits you. Manual source addresses are under **Audio → OBS → Advanced**.


In **Audio > WASAPI**, the master uses channels 1 + 2. With one stereo pair, practice on the master. The footer says **Set up cue**. For private cue, choose a spare stereo pair on a multichannel device or a second independent endpoint with a distinct name. Output changes apply immediately and can briefly interrupt sound. Test at low level. Under **Phones**, **Master** adds the master to the blend, **Mix** moves from cue to master, and **Level** sets headphone volume. A reported disconnect closes the affected route. If reconnection fails, choose **Retry outputs**. External drivers and virtual mixers can still combine signals.

**Computer audio in headphones** mixes a Windows playback device into your private cue. Open a separate headphone output first. Select the device your other apps use, turn monitoring on and adjust Volume. The Phones level controls the combined signal. Selecta keeps computer audio out of the master, recordings and room. OBS may capture it separately if Desktop Audio is enabled. Monitoring starts off and resets when you reopen outputs.

Choose an ASIO driver under **Audio > Audio driver** to open it straight away. Choose **Windows audio** to go back to your last Windows outputs. Selecta uses the driver's last pairs, or master on 1 + 2. If the new output does not open, the old one starts again and Audio says why. Select separate master, headphone and optional booth pairs below the driver, then choose **Open ASIO outputs** to apply them. Decks, recordings and rooms keep running during a switch, but you hear a short gap. Selecta asks first if decks are playing.

When a DDJ-FLX4, FLX6 or FLX10 connects and its own ASIO driver is installed, Selecta offers to use it. **Yes** switches this time. **Always** also switches on later connections. **No** keeps your audio. **Never** stops the offer. If music is playing, you started a recording or you are in a room, choose **Switch now** or **Keep current audio**. Your decks and recording keep going through the gap, and your microphone turns off. If the controller's sound has already stopped, for example after its USB cable came out, Selecta offers to reconnect it and the decks keep running. With **Always** it reconnects by itself when the controller returns. Change the choice for each controller in **Audio**. The FLX10 opens master on 1 + 2 and cue on 3 + 4. Other controllers open with headphones off until you choose a pair.

For ASIO inputs, only assign isolated line and mic feeds in solo practice. The mic opens muted. Master WAV includes audible inputs. Clear inputs and reopen the outputs before using replay or joining a friend. If a recording with a replay is open, connecting an ASIO input saves it and the next one is WAV only. Selecta asks first if you started that recording yourself.

**DDJ-FLX4, FLX6, FLX6-GT and FLX10** have built-in MIDI profiles. Use **File → Controller settings → Check controls** for a silent test of pad presses, releases and lights. Choose **MIDI ports** if the device appears under a different name. Fader start is off by default. Read the [controller guide](MIDI%20Learn.md#controller-profiles) before using the device. The FLX10 profile has been checked on a real unit. The FLX4 and FLX6 profiles follow the manufacturer's message lists and have not yet been checked on a unit. The profile leaves audio routing to you.

**MIDI Learn** lets you replace one fader or build a mapping from scratch. Click **MIDI**. Your music, room and recording carry on, and your controller can’t move the mix until you choose **Done**. Pause a deck or change its volume on the screen. Pick a device under **Listen to**, or use the round arrow to connect and rescan. Select a dashed outline, then move a knob or press a button. Compare the previous and new inputs. Choose **Assign**, **Replace binding** or **Move binding** to save. To edit a connection, choose **Custom** in **Bindings**. Change the input, reverse a fader or remove the binding to restore the built-in control. **Done** returns to the decks.

Inputs use MIDI notes, 7-bit control changes and 14-bit pitch bend. The built-in profiles also support their documented pairs of high and low bytes. A pad follows the mode and page on its deck. Try the eight beat jumps after leaving MIDI Learn. Bindings are saved by device in **Data/midi.json**.

## A private set with a friend

1. Open **B2B → Start a room**. Use **Copy link** to share the decks or **Radio link** to share the player. Guests can also enter the six-character code under **Join with a code**. For an unlisted room, choose **Create room code** first. Guests start as listeners. The owner can approve requests individually or enable **Automatically approve new DJ requests** for this session. **Direct DJ access** skips approval for anyone holding that private link. In a browser, listeners see only the songs they can hear, with **Show DJ view** for the decks. A DJ who joins mid-set in a browser hears a close mix at first, and the room's exact mix once the tracks on the decks are downloaded, usually within two minutes. The first computer keeps time until you pass leadership.
2. Bring your own tracks. Selecting one for a deck shares audio with the room. Previews can send sections on hover or from the next playlist row. Turn them off in **Settings → Rooms → Share previews in B2B** or use the lock on private tracks and playlists. Anyone who receives audio can record it.
3. Load a free deck, wait for **Ready** and press **Play**. All admitted DJs can control every deck by default. The room owner can turn off **Let all DJs control every deck** in the audience settings. With it off, open **Pass deck** and choose a friend. You keep control until they press **Accept deck**. Use **Release** to free a stopped deck. Each person starts and stops their own recording.
4. Use **B2B → People** to pass leadership, manage access or start a vote. Before quitting as leader, wait for the next DJ to accept and get the **Leader** badge. If your connection drops, keep the window open for automatic recovery. Start a new recording after reconnecting. The [room guide](Rooms.md) covers handoffs, partial tracks, shared audio and privacy.

## Review and files

Drag the lanes or the slider to preview a time. Playback pauses while you drag. Hold still for one second to refresh the decks without releasing. Release to hear the new position if you were listening, or stay paused if you were inspecting a frame. Press **Esc** to cancel. With the slider focused, the arrow keys move by one sample.

The decks show the last displayed controls. **Measured sound** shows actual controls, positions and peak dBFS for the audio block at the cursor. The four lanes show the gaps in each channel's contribution. Select an entry or filter by edit. Click any star to return to that time. Notes and favorites stay in your local collection and leave the original performance untouched.

Choose **Performance** to mark the start of the live set. Switching back to **Practice** closes that range. A new Performance start replaces the previous range in the same recording. Selecta keeps the original session.

In **Review → Trim**, scrub to each boundary and choose **Set start here** or **Set end here**. **Main set** selects the longest stretch of mixing separated by at least a minute of silence on the decks. Check the highlighted range, then choose **Save trim**. **Full recording** restores both edges. The timeline stays navigable outside the set.

**Review → Edit set** saves a range on this computer. The original take, flags and notes stay intact. **Use suggested** trims to audible deck activity. By default, an opening or closing section up to 30 seconds long is skipped if at least 10 seconds of silence separate it from a longer set. Adjust these limits under **Trim settings**. Check the waveform for mic intros, quiet passages and continuous outro music. Export the range as a separate WAV in **Clips**. Audio-only recordings still use **Clip**.

Switch between **Practice** and **Performance** in the desktop toolbar. The selected mode carries over to your next session. Open **Recordings** to see recording time, finish the take or change its label later. Use a format with replay data to keep track history. A WAV alone has no deck history.

In **Practice**, **Play all**, **Stop all** and **Unload all** stand beside the switch. **Play all** starts ready, paused decks you can control, leaving playing decks alone. **Stop all** stops decks and sampler pads. **Unload all** stops and ejects decks without asking. Room permissions still apply.

In **Performance**, the set timer next to the local clock starts when a playing deck reaches the master. A second of master silence starting in the first minute re-arms it. After that the timer runs through breaks. **Reset performance timer** starts over if music is playing or arms the timer for the next start. Resetting leaves the recording alone.

**Performance** counts tracks heard on the master within the saved range. Two tracks qualify as a double after 16 seconds together by default. Change **Minimum overlap** in **Edit set** if transitions are getting counted. **Practice** keeps those pairs available in Discover without treating them as live plays. **Review** lets you approve individual doubles without counting the set as a performance. Trimming or relabeling replaces that take’s contribution. Manual **Mark Mix** points stay intact.

In **Recommended → Set history**, choose **Never played live** for tracks absent from your saved performances. With a deck loaded, choose **Never paired live**, **Practiced together only** or **Played together live**. A pair counts if the candidate overlapped any loaded track. Hover over a symbol for its meaning. Clearing session play history does not erase saved performances.

**Tracklist → Description** drafts a numbered list in performance order for the saved range. Check local credits and replace missing names marked **ID**. Clear a line to skip it. Review before copying. With a recorded master, choose **Save SoundCloud files** to export the trimmed Master.wav and Description.txt together. Hiding a name only changes the credits. The track is still audible. Review the files and use the SoundCloud upload page to publish.

**Tracklist** lets you choose public labels for audible passages, review the result and save a separate JSON file in **Data/Exports**. Leave a label blank to omit that track. Use the trim option if the audio you plan to share starts later or ends earlier. [How these times work](Connections.md#save-a-tracklist-for-vrdex).

**Export CSV** saves three tables in **Data/Exports**. Room recordings add a **.room.json** file with the DJ names, edit labels, room start frame and clock changes. The main file has positions, EQ, Color controls, faders, post-fader channel levels, master processing, gain reduction and final master level, on-air flags, Beat FX settings and sampler peaks. **.actions.csv** lists who did what, the input used (**unknown** if it could not be told), the edit, marks, jog state, key shift, active pads and sample boundaries. **.entries.csv** lists audible spans with exclusive end frames. Time runs at 48,000 frames per second. Gains and peaks are linear. A peak of 1 is 0 dBFS.

Use **Favorite here** at as many moments as you like. Reopening the recording goes to the most recent favorite. **Notes** lets you save a comment at a time, edit it and jump between saved moments. Unmarking a favorite keeps its note. The [local tool](Local%20tool.md) can list the exact overlaps, read notes and preview native playlist changes.

**Mix it again** starts a separate offline recording with Replay on and the selected WAV setting. **Back to decks** opens empty offline practice. Personal recordings live under **Data/Takes** unless you choose another folder with **Recordings → Change…**. Earlier recordings stay where they were made and are still listed. A recording stops by itself when its drive is nearly full or a write fails, and a notice says why, how much was kept and where. An automatic recording leaves 1 GB free and one you started leaves 64 MB. Selecta tells you once when less than two hours of space are left, and **Recording drive is nearly full** appears in the last hour. A click shows the time left. Replay reconstructs sound from local originals. For a shared track you don't have, the timeline remains available and you can listen if you also recorded the stereo WAV. You need the exact local files to retry. If a deck is already playing when you start recording, the replay can include a few seconds of source positions and effect settings needed to reconstruct the opening sound. The visible timeline starts with your press. A replay never includes audio samples. For WAV-only recordings open **master.wav** there. Allow about 1.4 GB an hour for the stereo float WAV and up to 0.2 GB for the replay files. Older versions of Selecta can’t open the replay of a recording made by this version, but its WAV plays anywhere. Keep **Data** private and back it up separately.

**Recording drive is too slow** appears if the drive falls more than two seconds behind. Keep the app open and pause other disk work. The recorder catches up in the background. Its memory is finite. If you see **Recording incomplete**, finish the recording, check the drive and start another. Live sound continues. If the drive saved **incomplete.json**, Recordings marks the take **Incomplete** and shows why it stopped. Choose **Clip** to listen to the saved stereo audio. Replay is unavailable. If the drive could not save the error, check the recording folder for **master.wav**. **Verify.ps1** checks the supplied files and skips personal data.

## When something goes wrong

Selecta keeps a log in **Data/Logs** (installed copies: `%LOCALAPPDATA%\Selecta\Data\Logs`; portable copies: the **Data** folder next to `Selecta.exe`). **Help → Open logs folder** opens it. **selecta.log** records the version, audio output changes and failures, MIDI controllers coming and going, room connections and reconnects, what the [room clock](Rooms.md#when-a-room-goes-wrong) saw, update checks, tracks that failed to load and the messages Selecta showed you. Room messages that can name a person are written only by the room clock, by role. Each file stops at about 2 MB and the two previous files are kept. If Selecta stops unexpectedly, it also saves a **crash-*.txt** file there and mentions it the next time it opens.

Before anything is written, music paths become `<path>`, your Windows user folder becomes `%USERPROFILE%`, tracks appear only as a short ID and room codes, keys and tokens become `<redacted>`. The log may name your audio driver or controller.

To report a problem, open **Help → Diagnostics → Review report**. The report adds the recent log lines and the last three crash files to the usual measurements. Read it, select **Save report**, and send the saved file from **Data/Checks** to the person helping you. Nothing is uploaded.

## Microphone and monitor recovery

The audience mic goes to your speakers, booth, recording and stream. To talk only with the DJs in your room, use [voice chat](Rooms.md#talk-to-the-other-djs) instead. Set it up once:

1. Open **Audio** and choose a microphone. The decks play on. It opens muted and the level meter moves. Windows audio uses the first input channel.
2. Press **Listen in headphones** to hear exactly what the audience would. This needs headphones on a separate device or pair. Set the level and EQ.
3. Press **Audience mic** beside the speaker level. It turns red and says **On air**. Press it again to turn it off.

The first press uses **Talkover**, which lowers the music while you speak. Selecta remembers the microphone and how you last went on air. After a restart it opens nothing until you press. The arrow beside the button has **On**, **Talkover**, headphones, levels and the device. Talkover reacts to any sound in the mic, so loud monitors near it keep the music low until you turn it off. Select **Mic** as the Beat FX target to put an effect on your voice.

A microphone that is off gets in the way of nothing. Going on air or listening in headphones saves Selecta's own recording of your set, and the next one is WAV only, because a replay cannot hold your voice. If you started the recording, Selecta asks first. If the microphone is on when you join or start a room, choose **Turn off and continue**. It stays chosen, and one press opens it there.

In a room, everyone hears the same mic at the same moment of the music: every DJ, the listeners, each stream and each recording, replays included. Any DJ who can change the mixer can use it, one at a time. The button of the others shows who is on air, and any DJ can press it to turn the mic off. **Talkover** lowers the music for everyone. Your voice comes back in the room's mix about a fifth of a second after you speak, more on a slow connection. Turn the master down in your headphones while you talk, or take them off. If your voice stops reaching the room, the music comes back up at once and the mic closes after two seconds. It closes at once if you leave or lose the connection, and never comes back on by itself. While it is on, the clock can't move to another computer. [Voice chat](Rooms.md#talk-to-the-other-djs) stays separate. Mute it before you go on air, or the DJs who hear it get your voice twice.

If the microphone is unplugged, the music keeps playing. It stays off when you plug it back in. If your controller connects with its mic switch already up, flip the switch off and on. **Mic in speakers** in red means the headphone mix plays through your speakers, where the mic can hear itself.

For an ASIO driver, assign the mono mic channel under **Local line and mic inputs**. Changing it stops the sound for a moment, and you disconnect it there before a room.

If the Windows speaker device drops out, the master clock continues and Selecta retries the same outputs every three seconds. The mic returns muted.

Solo and rooms you create start with your saved master EQ and dynamics. Your own changes as room owner update those preferences. Joining another DJ's room uses that room's mix without replacing your defaults.

### Cue through speakers

In Audio outputs, set Headphones to **Cue through speakers** and open the outputs. Select a deck's headphone button to hear it even with its fader down. Turn on Master in the cue section to blend in the live mix with Mix. Clear the last cue to hear normal playback again.

The speaker feed changes locally. Selecta's OBS feed, recordings and room keep the master. Anyone near the speakers can hear the cue, including a microphone or a desktop audio capture. Use headphones on that output when cueing a mic.
