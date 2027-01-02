# Marks on a waveform

Every line on a waveform has one role. [indicators.ts](../src/indicators.ts) lists the roles with their width, color and shape. The decks, the whole-track view, **Grid & cues** and Drop Preview all paint from that list.

## Saved or found

- **What you saved** is a solid line from the top edge to the bottom. Its head stands at the top: a triangle that points down for a memory cue, a flag with the pad's number for a hot cue. A name or an icon goes on the flag. A saved loop also has a bar along the top for as long as it lasts.
- **What Selecta found** is a dashed line that starts below the heads and ends in a foot on the bottom edge. Its name stands on that foot. A phrase keeps this look after you correct it. On the whole-track view it only fills the lower half.

Color is never needed to tell them apart. The start cue belongs to the deck, so its triangle points up from the bottom edge. Beats and bars are plain lines.

![Two marks on one place, enlarged, on loud and quiet music](indicators.png)

## Order

From the lowest to the highest:

| Role | Shape | Width | Color |
| --- | --- | --- | --- |
| Beat, bar | Line, brighter at each end | 1, 2 | Gray, or your bar color |
| Bass hit | Short foot at the bottom | 2 | Green |
| Phrase, phrase inside a drop | Dashed line with a short foot | 1 | Blue, gray |
| Drop end | Dashed line with a long foot back into the drop | 2 | Lavender |
| Drop start | Dashed line with a long foot into the drop | 4 | Lavender |
| Memory cue | Line with a triangle at the top | 2 | Your color |
| Hot cue, note | Line with a flag at the top | 2 | Your color |
| The same with a text on its flag | Solid bar with a tag | 4 | Your color |
| A marker set to **Boldest** | Solid bar with a triangle or a tag | 6 | Your color |
| First beat of the grid, only in **Grid & cues** | Flat cap at the top | 2 | Teal. Amber if the first beat is a guess |
| Start cue | Line with a triangle at the bottom and **Cue** | 2 | Yellow |
| Loop, loop in point | Edges with a tinted area between | 2 | Yellow |
| Previous stop, next stop | Arrow beside the line it stands on | | Orange, teal |
| Smart Snap guide | Plain line | 2 | Blue |
| Waiting jump | Dashed line | 2 | Yellow |
| Playhead | Line with a triangle at each end | 2 | White, or your playhead color |

Widths are in CSS pixels and round to whole screen pixels. The whole-track view draws the thickest ones a little thinner. Shape says what a mark is. Color helps, but you can choose cue colors freely and not everybody sees them the same, so no role depends on color alone.

## Two marks on one place

The highest mark keeps its width. Every mark below it shows an equal edge on both sides: what is left of its own width, or at least one CSS pixel and never less than one screen pixel. A dark edge goes around all of them.

So the start cue on the start of a drop has lavender dashes on both sides. An edge on one side only means that the marks are close but not on the same place.

The arrows for the previous and next stop nearly always stand on a cue or a phrase. That line already shows the place, so it stays whole and the arrow goes beside it. Only a stop without a mark, such as sixteen bars away, draws a line of its own.

## What matters more

Plain cues are thin and a marker with a text is bold. Everything you saved lies above everything Selecta found. Right-click a marker and use **Line** to choose **Thin**, **Bold** or **Boldest** yourself. Of two marks close together the bolder one is drawn on top, also over the other's flag.

A flag points to the right. It goes left by itself if the right side would hide a bolder mark or has no room for the name, and the left side does. **Flag** in the same menu fixes it to **Left** or **Right**. Both choices are saved with the marker's color and icon, and go wherever those go.

A stopped deck draws the music on whole screen pixels too, so each line stands exactly on its beat. While a deck plays the music glides and the lines move by whole pixels.

## What is left out

- Several saved points on one place look like one, the boldest. Hover to see all names.
- A phrase found by counting beats is left out when it is closer than ten pixels to the phrase before it. A cue never hides a phrase.
- The Smart Snap guide replaces the arrow of a stop it stands on.
- The playhead covers what it passes on the whole-track view, except for the edges when it stands on a mark.

## Labels

- Tags take the top row, with the pad's number, the triangle of a memory cue or the icon you chose. A text that doesn't fit is left out, not cut. The marker list and the marker's form show the same sign.
- Phrase labels take the bottom row, right of their line, or left if something covers that place. They come into view with their line. A label that would touch another one is left out. In **Grid & cues** they stand above the times on the bottom edge.
- Bar numbers stand below the tag row.
- **Cue** goes first in the bottom row. The loop label moves right to make room, and is left out if the loop is too short.
- Every label has its own dark or colored plate, so the music never shows through.

## Add a mark

Add the role to the list at its layer. Then add the mark where the others are collected, in `standing` in [wave-overlay.ts](../src/wave-overlay.ts). Stacking, edges and sharpness follow. `node Tests/indicators-view.mjs <folder>` checks every pair and draws the pictures.
