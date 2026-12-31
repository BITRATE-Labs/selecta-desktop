# Assigning controller sides to decks

Open **MIDI → Deck Select → Edit assignments**. Set up the decks each hand should reach, then choose **Apply**. The desktop remembers the order locally for that controller model and MIDI input. The browser stores its own choice. One native controller is active at a time on each computer.

## Choose the channels

- **DDJ-FLX4, FLX2, 400, Kontrol S2 MK3 and the two-deck Numark models** start on decks 1 and 2. Tap the deck numbers for each side in the order you want. Tap a number again to remove it. A single deck keeps that side fixed.
- **DDJ-FLX6, FLX6-GT, FLX10, GRV6, 1000, XDJ-AZ, Kontrol S4 MK3, Mixtrack Platinum FX and NS4FX** start on channels 1 and 2, with 3 and 4 on the second layer. To map the four printed channel numbers to 5, 8, 1 and 4, choose those numbers in the four channel menus. The left side switches between 5 and 1. The right switches between 8 and 4. The four mixer strips keep those destinations even when the other layer is lit.
- For a longer sequence, add more numbers below the channel menus. The active channel controls the selected deck, and the other channel on that side points at the next deck. A physical layer change steps through the sequence. A repeated report of the same layer has no effect.
- Each side needs at least one deck. The same deck can appear once on each side. **Swap sides** exchanges the two lists. **Restore defaults** returns to the factory order.

Use the current deck menu to jump to a particular destination, or **Next** to step forward. The default keys are comma for left and period for right. Change them under **Settings → General → Keyboard shortcuts**. On Windows, **Learn Next button** assigns a spare button. In MIDI Learn, a numbered deck target stays fixed while a left or right target follows that hand.

## Playing together

Three DJs could save these orders on separate controllers.

| Controller | Left order | Right order | First pair |
| ---------- | ---------- | ----------- | ---------- |
| A          | 1, 5       | 2, 6        | 1 and 2    |
| B          | 3, 7       | 4, 8        | 3 and 4    |
| C          | 4, 8       | 3, 7        | 4 and 3    |

With **Let all DJs control every deck** on, B and C can work on the same decks in opposite order. With it off, the room checks permission on each action. Changing the assignment never claims or passes a deck. **Assign decks to each DJ on join** can provide [a starting set of decks](Rooms.md#divide-the-decks) automatically.

## Find the deck and catch a control

- Look for **L** and **R** beside the software deck number. The channel summary shows each physical channel and its destination. Lights, pads, meters and FLX10 platter artwork follow the assigned deck. In **Layout → Decks**, **Deck number and color on FLX10 artwork** switches the badge on or off. Printed channel numbers and hardware layer indicators still identify the physical channels.
- **Layout → Decks → Deck number** keeps the software order stable. **Follow controller** uses the assigned channel order. **Custom** lets you choose each position. Mixer channels and waveform lanes can have their own order. None of these display choices changes what the controller plays.
- Enable **Show physical positions when they differ** to see where a fader or knob sits after a layer switch or another DJ’s move. An amber **Catch** mark means move to the live value first. A coral **Instant** mark means the next movement sets the live value. The hint also tells you when a fader must first return to zero.
- When changing destinations, release held buttons and check the physical markers before raising a fader. Selecta releases ongoing gestures on their original decks and ignores a held button until it comes up. Global controls such as the crossfader stay global.
- **Dual** links the software pairs 1 and 3 or 2 and 4. Use the side assignments for other combinations.

## Checking a controller

With the channel faders down, load distinct tracks and compare the **L** and **R** outlines, headphones, pads and meters after each layer change. Test play, cue, copy and a jog movement on the new deck. Unplug and reconnect to check that the saved order returns without starting anything. On a four-channel unit, check the fader on the inactive layer as well.
