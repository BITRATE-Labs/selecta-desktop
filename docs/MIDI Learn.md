# Map the desk to your controller

To try a spare fader, plug in both controllers. Choose **MIDI** in the top bar. You can move physical controls here without changing the mix.

You can stay in a room and leave your recording running. If something has to stop first, Selecta asks and then opens MIDI Learn:

| What is on | Choose | What happens |
| --- | --- | --- |
| Your decks or sampler pads | **Stop the decks and continue** | They pause and your tracks stay loaded. In a room only your own decks stop, and everyone hears that. |
| A microphone or line input | **Turn off and continue** | It stays off until you turn it back on in Audio. If music is playing too, one question covers both. |
| A review | **Back to decks and continue** | The review closes. The recording stays saved. |

**Keep playing** or Escape changes nothing. **Check controls**, **Measure a turn** and **Help → Diagnostics → Listen** ask the same way.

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

Generic devices can send notes, 7-bit control changes or 14-bit pitch bend. The [DDJ-FLX10 guide](DDJ-FLX10.md) covers its paired messages, feedback and device tests. **File → Controller settings** handles ports and calibration. The app keeps bindings in **Data/midi.json** in the [current profile](Installation.md).
