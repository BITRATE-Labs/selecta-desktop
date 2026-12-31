# Map the desk to your controller

To try a spare fader, plug in both controllers. Choose **MIDI** in the top bar. You can move physical controls here without changing the mix.

You can map with music playing, in a room, while recording and in a review. Nothing stops and Selecta asks nothing. **Check controls**, **Measure a turn** and **Help → Diagnostics → Listen** work the same way.

* While one of these screens is open, your controller can’t move the mix. A strip on the screen shows each loaded deck with its time left, a play or pause button and its volume, by mouse or keyboard. It works with **Hardware only** too.
* A live microphone can always be turned off, with the controller's own mic switch, a button you mapped to **Audience mic on / off** or **Mute microphone** on the strip. The switch and button can’t turn it on until you finish.
* Opening the screen lets go of anything you hold on the controller, such as the top of a jog wheel or Cue.
* In voice chat, **Press on, press off** ends when one of these screens opens. **Mute voice chat** is on the strip. A performance warning also shows there.
* When you finish with music playing, your controller takes over without a jump. A fader or knob you moved meanwhile waits until you bring it to its place on screen. One you did not touch works at once. A button or wheel you are still holding does nothing until you let go.
* A switch or selector you moved meanwhile, such as crossfader assign or line input, is not applied. Selecta tells you. Move it away and back to use it.
* If nothing is playing, the pickup choice in **Settings → Controller** applies as usual.
* If the screen stops responding, your controller is back after ten seconds.

1. Pick the spare device under **Listen to**. Use the round arrow to rescan after plugging in a device.
2. Click the dashed outline on the channel fader. Move the spare fader. Check the new device, channel and control number. If another input arrived first, choose **Try again**.
3. Choose **Replace binding**. Click **Done**. With the volume low, move each fader separately. Only the spare should move this channel. A custom replacement stays in effect after restart, even if the spare is unplugged.
4. To put the original back, reopen **MIDI**, filter **Bindings** to **Custom** and select the fader. Choose **Remove**, then **Remove binding**. If a built-in assignment exists it works again.

## Change a mapping

Select **Custom** to see your changes, or choose **All controls** to find an action hidden by the current layout. Search by deck number or action. **Change input** starts listening again. For a knob or fader, **Reverse direction → Save direction** changes which end is high.

| Choice | What happens |
| --- | --- |
| Assign | Save a new mapping. |
| Replace binding | Give the selected action a different physical control. |
| Move binding | Take the input from the action shown in the warning. Check both actions before saving. |
| Try again | Discard the proposed input and listen again. |
| Discard & close | Leave without accepting the pending input. Previously saved bindings stay in place. |

For beat jumps, bind the eight pads in their physical order. On the deck choose **Jump**. The default pairs move back and forward by 1, 4, 16 and 64 beats. Changing modes changes what those pads do. Use the deck's pad settings to change the distances.

## Change the visuals with a pad

1. Choose **MIDI** and search **Bindings** for **visuals** or the name of a visual.
2. Pick **Next visual** or a visual such as **Breakneck**, press the pad and choose **Assign**.

The pad works from any page and changes only the picture. If it is a pad on your DJ controller, Learn names what it does now. **Move binding** takes it for the visual in that pad mode and page only.

**Scene 1** to **Scene 8** put that scene of your list on air. **Hold for blackout** keeps the picture black while the pad is down. Drummed quickly, it goes black at most three times a second.

A visual changes over two beats. The [Director](Stage.md) goes on from there. Set it to **Off** to stay on what you picked.

## Input types

Generic devices can send notes, 7-bit control changes or 14-bit pitch bend. The [DDJ-FLX10 guide](DDJ-FLX10.md) covers its paired messages, feedback and device tests. **File → Controller settings** handles ports and calibration. The app keeps bindings in **Data/midi.json** in the [current profile](Installation.md).
