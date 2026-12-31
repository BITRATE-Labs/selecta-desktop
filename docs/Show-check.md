# Selecta show check

## Before anyone hears the mix

1. Start Selecta. Use the DDJ-FLX10 for MIDI only. Keep **Audio outputs → Devices** on WASAPI with your headphones. Use FLX10 ASIO only if you have tested it on this PC.
2. Check trims, deck faders and crossfader before pressing Play. Selecta reads the controller’s physical positions on connection. Start with the master low.
3. For direct streaming, open **Visuals → Stream** and check the selected profile, its services, picture and master mix. Check every window capture for private text. Wait until you intend to broadcast before confirming **Go live**. Skip the OBS steps if you only stream directly.
4. If you use OBS, choose **Visuals → OBS → Add to OBS** or **Repair**. For both outputs, check **Also send via Spout** in the **Stream** panel.
5. In **Audio outputs → OBS**, press **Start output**. In OBS, open the scene you stream. Check that **Selecta Sound** is connected and unmuted. Mute every microphone and interface source you are not using. Play one track briefly and check that only one mix reaches the recording.
6. For a manual OBS web page source, press **Start stage**, select the matching layout and **Copy stage address**. Use one Browser source below. If it’s missing, add it with the copied URL, custom 30 fps and **Shutdown source when not visible** off. The Stage address is separate from the audio address.

| Show | Browser source | Picture check |
| --- | --- | --- |
| Full frame | Selecta Stage, 1280 × 720, copied URL unchanged | One full-screen picture on the 16:9 screen. |
| Orbit | Selecta Stage - Orbit, 1920 × 1080, choose Orbit before copying | Enable **ADVANCED UV** on the upper-deck Googie board. Check each deck and the laptop. For an optional muted loop, put the file at `Stage/media/laptop.webm` in the Selecta profile. |

If you use OBS, make a short **local** recording and play it back for sound, picture and timing. Check the space on each recording drive. On a stack, brief limiter activity is fine. Auto gain shows cuts left of center and lift to the right. For slow lift alone, keep Upward compression off. With both on, check **Max boost** in Audio settings. If the limiter stays busy, lower the channel trims. Auto gain can hold through a quiet break and should ease back after the cut.

## Two minutes on the controller

Check Play, Cue and their lights. Move one channel fader and the crossfader. Nudge, scratch and release. Try a hot cue and a hand-set loop. Change Beat FX channel and depth. Switch to decks 3 and 4 and confirm which deck responds.

## Ten-minute rehearsal

Start one Selecta recording. Flag each boundary. Say **Starting [mode]** and **Stopped** for each segment. Wait for confirmation before the next start.

| Time | Mode | What to say and do |
| --- | --- | --- |
| 0:00–2:30 | Manual | “Watch only.” You load and play. The agent logs timing and levels. |
| 2:30–5:00 | Setup | “Quad on track A. Bring track B in at its drop. Arm it and wait.” Check the four titles and cue positions before you start. |
| 5:00–7:30 | Hybrid | “I have the faders. Duck track B at the build and the drop.” The agent announces each agreed move. |
| 7:30–10:00 | Agent only | “Start the quad, then cut to track C solo. Stop at ten minutes.” Confirm all decks stop, end the recording and check its duration. |

## If something drops out

Keep the playing deck running. Use the screen if the controller disconnects. Close any competing MIDI app, reconnect and check levels before touching a fader. If Selecta restarts, lower the OBS **Selecta** fader, reopen audio, restart output and Stage, then restart the OBS media source if needed. Check the meter before raising the fader. If recording fails, keep mixing, note the folder and check **master.wav** before starting another take.
