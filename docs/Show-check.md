# Selecta show check

## Before anyone hears the mix

1. Start Selecta. Use the DDJ-FLX10 for MIDI only. Keep **Audio outputs → Devices** on WASAPI, **Headphones (Shure MV7+)**. Leave FLX10 ASIO closed until the crash fix passes a hardware test.
2. Check trims, deck faders and crossfader before pressing Play. Selecta reads the controller’s physical positions on connection. Start with the master low.
3. In **Audio outputs → OBS**, press **Start output**. In OBS, open **DJing**. Check that **Selecta** is connected and unmuted. Keep **Scarlett**, **TestScarlett**, **MainMic** and **Desktop Mic** muted. Play one track briefly and check that only one mix reaches the recording.
4. On a build with **Stage page for OBS**, press **Start stage**, select the matching layout and **Copy stage address**. Use one Browser source below. If it’s missing, add it with the copied URL, custom 30 fps and **Shutdown source when not visible** off. The Stage address is separate from the audio address.

| Show | Browser source | Picture check |
| --- | --- | --- |
| ESRR | Selecta Stage - Simple, 1280 × 720, copied URL unchanged | One full-screen picture on the 16:9 screen. |
| Orbit | Selecta Stage - Orbit, 1920 × 1080, choose Orbit before copying | Enable **ADVANCED UV** on the upper-deck Googie board. Check each deck and the laptop. For an optional muted loop, put the file at `Stage/media/laptop.webm` in the Selecta profile. |

Make a short **local** OBS recording. Play it back for sound, picture and timing. Verify space on both recording drives. On a stack, brief limiter activity is fine. Auto gain shows cuts left of center and lift to the right. For slow lift alone, keep Upward compression off. With both on, check **Max boost** in Audio settings. If the limiter stays busy, lower the channel trims. Auto gain can hold through a quiet break and should ease back after the cut.

## Two minutes on the controller

Check Play, Cue and their lights. Move one channel fader and the crossfader. Nudge, scratch and release. Try a hot cue and a hand-set loop. Change Beat FX channel and depth. Switch to decks 3 and 4 and confirm which deck responds.

## Ten-minute rehearsal

Start one Selecta recording. Flag each boundary. Say **Starting [mode]** and **Stopped** for each segment. Wait for confirmation before the next start.

| Time | Mode | What to say and do |
| --- | --- | --- |
| 0:00–2:30 | Manual | “Watch only.” You load and play. The agent logs timing and levels. |
| 2:30–5:00 | Setup | “Quad on Holy Moly. Bring Lock Stock in at its drop. Arm it and wait.” Check the four titles and cue positions before you start. |
| 5:00–7:30 | Hybrid | “I have the faders. Duck Lock Stock at the roar and the drop.” The agent announces each agreed move. |
| 7:30–10:00 | Agent only | “Start the quad, then cut to Reload It solo. Stop at ten minutes.” Confirm all decks stop, end the recording and check its duration. |

## If something drops out

Keep the playing deck running. Use the screen if the controller disconnects. Close any competing MIDI app, reconnect and check levels before touching a fader. If Selecta restarts, lower the OBS **Selecta** fader, reopen audio, restart output and Stage, then restart the OBS media source if needed. Check the meter before raising the fader. If recording fails, keep mixing, note the folder and check **master.wav** before starting another take.
