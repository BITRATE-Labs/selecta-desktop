# Marks on a waveform

Every line on a waveform has one role. [indicators.ts](../src/indicators.ts) lists the roles with their width, color and shape. The decks, the whole-track view, **Grid & cues** and Drop Preview all paint from that list.

![Two marks on one place, enlarged, on loud and quiet music](indicators.png)

## Order

From the lowest to the highest:

| Role | Shape | Width | Color |
| --- | --- | --- | --- |
| Beat, bar | Line with a small wedge at each end | 1, 2 | Gray, or your bar color |
| Bass hit | Short foot at the bottom | 2 | Green |
| Phrase, phrase inside a drop | Line | 1 | Blue, gray |
| Drop end | Bracket that opens into the drop | 3 | Lavender |
| Memory cue, hot cue, note | Line with flags | 2 | Your color |
| The same with a text on its flag | Solid bar with a tag | 4 | Your color |
| Drop start | Bracket that opens into the drop | 6 | Lavender |
| A marker set to **Boldest** | Solid bar with flags or a tag | 6 | Your color |
| First beat of the grid, only in **Grid & cues** | Flag at the top | 2 | Teal. Amber if the first beat is a guess |
| Start cue | Line with flags and **Cue** | 2 | Yellow |
| Loop, loop in point | Edges with a tinted area between | 2 | Yellow |
| Previous stop, next stop | Arrow beside the line it stands on | | Orange, teal |
| Smart Snap guide | Plain line | 2 | Blue |
| Waiting jump | Dashed line | 2 | Yellow |
| Playhead | Line with a triangle at each end | 2 | White, or your playhead color |

Widths are in CSS pixels and round to whole screen pixels. The whole-track view draws the thickest ones a little thinner. Shape says what a mark is. Color helps, but you can choose cue colors freely and not everybody sees them the same, so no role depends on color alone.

## Two marks on one place

The highest mark keeps its width. Every mark below it shows an equal edge on both sides: what is left of its own width, or at least one CSS pixel and never less than one screen pixel. A dark edge goes around all of them.

So the start cue on the start of a drop has lavender on both sides. An edge on one side only means that the marks are close but not on the same place.

The arrows for the previous and next stop nearly always stand on a cue or a phrase. That line already shows the place, so it stays whole and the arrow goes beside it. Only a stop without a mark, such as sixteen bars away, draws a line of its own.

## What matters more

Plain cues are thin, a marker with a text is bold, and the start of a drop is the boldest. Right-click a marker and use **Line** to choose **Thin**, **Bold** or **Boldest** yourself. Of two marks close together the bolder one is drawn on top, also over the other's flag.

A flag points to the right. It goes left by itself if the right side would hide a bolder mark or has no room for the name, and the left side does. **Flag** in the same menu fixes it to **Left** or **Right**. Both choices are saved with the marker's color and icon, and go wherever those go.

A stopped deck draws the music on whole screen pixels too, so each line stands exactly on its beat. While a deck plays the music glides and the lines move by whole pixels.

## What is left out

- A bar under another mark only keeps its wedges. Phrases start on a bar anyway.
- Several saved points on one place look like one, the boldest. Hover to see all names.
- A phrase found by counting beats makes way for a cue closer than nine pixels.
- The Smart Snap guide replaces the arrow of a stop it stands on.
- The start cue leaves the top flag to another flagged mark on its place.
- The playhead covers what it passes on the whole-track view, except for the edges when it stands on a mark.

## Labels

- Tags take the top row. On low waveforms hot cue tags take the bottom row. A text that doesn't fit is left out, not cut.
- Phrase labels go left of their line, or right if there is no room. A label that would touch a tag or another label is left out, never cut.
- Bar numbers stand below the tag row.
- **Cue** goes first in the bottom row. The loop label moves right to make room, and is left out if the loop is too short.
- Every label has its own dark or colored plate, so the music never shows through.

## Add a mark

Add the role to the list at its layer. Then add the mark where the others are collected, in `standing` in [wave-overlay.ts](../src/wave-overlay.ts). Stacking, edges and sharpness follow. `node Tests/indicators-view.mjs <folder>` checks every pair and draws the pictures.
