# Orbit lighting profiles

The seven built-in controls work with the standard Orbit video receiver. A venue can offer more controls by pairing a lighting profile with a receiver that understands the same channel map. Importing a file only changes what appears in Selecta. It cannot install or detect a receiver.

## Use a venue profile

1. With DMX stopped, choose **Visuals → Orbit → DMX → Add lighting profile**. Open the venue’s JSON file.
2. Search by bank, group or control. A control marked **World** follows the venue. Its slider starts at the profile’s suggested value. Selecta can’t read the current value back from the venue.
3. Move a slider, click **Set** or choose an option to take control. **Release** hands one value back to the venue. **Release all** clears the extra controls while keeping the seven built-in settings.
4. Check the packed video and select **Send DMX**. Confirm the signal on the venue’s desk. After that, every change goes into the outgoing picture.
5. Choose **Stop DMX** to return to the world’s settings. Stop before replacing or removing a profile. Saved looks stay local and need the matching profile to recall their extra controls.

## Make a profile

This example gives one group an intensity slider and a direction switch.

```json
{
  "format": "selecta-lights",
  "version": 1,
  "id": 19,
  "name": "Stage",
  "groups": [
    {
      "bank": "Wash",
      "name": "Back wall",
      "controls": [
        { "channel": 1, "label": "Intensity", "min": 0, "max": 100, "initial": 60 },
        { "channel": 2, "label": "Direction", "options": ["Left", "Right"], "initial": 0 }
      ]
    }
  ]
}
```

Use a file up to 128 KiB. Pick an ID from 1 through 4095 and use a new one whenever channel meanings change. The ID identifies a mapping. The venue controls who may use it. Give each group a distinct name within its bank and up to 24 controls. Each channel from 1 through 360 can appear once. Labels can use up to 48 characters.

Sliders use a finite range within ±1,000,000. The initial value must fall within the range. Selectors have 2 to 10 distinct choices. Their initial value is a zero-based index. Keep personal preferences, access, rig cuts and momentary actions on the world’s desk. The video carries absolute values, and frames may repeat or go missing.

For a slider that runs from 0 to 1, add `"display": { "factor": 100, "decimals": 0, "suffix": "%" }` to show percentages. This changes only the readout. Use a positive factor up to 10,000, zero to four decimals and an optional suffix of up to six characters.

## Receive the packed video

Read the [patch data](../src/dmx-profile.json) together with the [sender](../src/lighting-wire.ts). Coordinates below start at zero in a 1920 × 1080 picture, measured from the top left. Sample grayscale at cell centers, starting at (1720, 8) with 16 pixels between centers on both axes. Scale both axes proportionally if the video changes size.

| Row | What the receiver reads |
| --- | --- |
| 0 | The existing 13 cells, including four guards and a complementary heartbeat. Require two transitions before using the feed and release it when it freezes for 1.25 seconds. |
| 1 through 5 | Reserved. |
| 6 | Two guards, the same two heartbeat cells, six base-four digits of the profile ID (least significant first), then three format guards. |
| 7 through 66 | Six channel pairs and an alternating row guard. Channel 1 starts in row 7. Channel 360 ends in row 66. |

For each pair the first cell is 224 when held. The next cell carries the slider byte or the center of a selector interval. A released pair is black. Empty rows have a black guard. With no extra channels, the entire extension is black. A held value of zero is different from a release.

Check the legacy signal, profile, guards and heartbeat before using any extended values. Release a channel if the row is damaged or the sender releases it. Keep the original desk values available for fallback. For a byte `b`, use `min + (max - min) * b / 255` or `min(count - 1, floor(count * b / 255))`. Allow for compression noise. A decoded zero cannot guarantee a blackout.
