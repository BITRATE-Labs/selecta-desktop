# Selecta Visuals and OBS

Run a set from Selecta. Connect OBS once, preview a clip privately, and change the venue screens without copying links or interrupting the mix. OBS handles encoding and streaming. This design is for desktop builds with Stage enabled.

## During a set

Open Visuals beside the display presets. Returning to the previous DJ view restores its decks, library and layout. Deck playback, keyboard transport outside text fields, controller input and the show continue when switching views. A compact strip in the DJ view offers the next cue, Take, and Auto.

```text
Visuals    Orbit       OBS connected     Layout    Back to decks
Preview                         Program
[selected surface or scene]     [current Stage output]
Pillars   Front   Ring   Laptop   Decks     Cut    Fade    Take
Bank 1   [clip] [clip] [clip] [clip] [+]        Auto off
```

```mermaid
flowchart TD
  A[DJ view] --> B[Visuals]
  S[Settings / OBS and visuals] --> C[Connect OBS]
  B --> C
  C --> D[Authenticate locally once]
  D --> E[Choose venue and add sources]
  E --> F[Check picture and master audio]
  F --> B
  B --> G[Choose surface group and clip]
  G --> H[Preview]
  H --> I[Take]
  I --> J[Program continues in DJ view]
  C -->|OBS unavailable| H
```

Today, changing a preset requires a new Browser Source URL. Keep that manual route under Advanced. The new route lets people rehearse without OBS and publish through a stable source per venue. Program shows Selecta's output, with a separate OBS connection indicator. It cannot certify what a remote viewer sees.

## Show controls

Import local WebM, PNG and WebP into a profile media library. Copy originals safely, show thumbnail banks, detect unsupported media before use and allow relinking. Scan existing Stage media and offer both Eclipse layouts when present. Keep credited media local. No bundled third-party clips or generated replacements.

Selecting a thumbnail changes Preview only. Take cuts or crossfades over one beat, falling back to 500 ms without a clock. Preload the incoming content and retain the outgoing scene if loading fails. Keep clips muted. Auto is opt-in per session and uses the selected bank only. Prefer tagged build, drop or breakdown cues on master phrase boundaries, falling back to energy and a 16-bar sequence. Hold without reliable timing, avoid immediate repeats and let any manual selection suspend Auto. Never seek or adjust a deck.

## Layouts

Start with ESRR at 1280 × 720 or Orbit Advanced UV v3 at 1920 × 1080. Edit a copy. Drag, resize, rotate, flip, group or assign surfaces individually, with numeric pixel and Unity UV entry. Show both the packed frame and isolated surface previews. Keep the original Orbit folds, deck order 3/1/2/4, laptop, joined ring, gutters and black DMX reservation. Validate bounds before saving. Support clips, images, deck views and existing Stage content. Preserve private titles and offer calibration in Preview. Save, undo and switching banks never publish an edit. Take applies the draft to its venue only. Changing output resolution requires a separate OBS source.

## Approaches

The selected approach uses built-in OBS WebSocket control and existing Stage Browser and master Media Sources. It avoids an extra installation and leaves OBS scenes independent of clip selection. A native plugin could later share GPU textures and audio directly, at the cost of platform and OBS compatibility work. Driving every switch through OBS would require managing many scene items and duplicate the venue mapping. Keep all cue changes in Selecta.

## Connection and recovery

Connect to local OBS WebSocket v5 with password authentication. Offer to remember the password in the OS credential store. Never log passwords or source URLs. On explicit Add to OBS, start Stage and master output and create a dedicated venue scene with a 30 fps Browser Source and one shared master audio input. Fit to the OBS canvas without cropping. Warn if the Orbit output would be scaled. Keep headphone cue private. Offer audio-only setup. Reuse verified managed sources by collection and identity, show conflicts and ask before adopting existing scenes. Leave unrelated sources, mutes, program selection, streaming and recording untouched. Avoid duplicate audio and flag potential desktop capture overlap.

Reconnect on launch only after opt-in. Show separate states for OBS, Stage clients and master audio. Repair missing sources explicitly. Keep output independent of the WebSocket control connection.

### Proposed live behavior

Each venue keeps its own Program, draft and bank. Only the selected venue can run Auto. Changing venues pauses Auto, leaves the other venue looping its current scene and never switches OBS.

Take requires a successful local preload. Each Stage viewer then loads the new scene independently and keeps its previous picture until ready. If decoding fails, that viewer holds its previous picture. Show an OBS source preview on demand through WebSocket so the operator can check the actual result. A connected viewer alone never counts as proof of playback.

Persist the last Take separately per venue, including any unsaved layout used for that Take. Restore only that snapshot with Auto off. Never show later private edits on restart. If no valid content is available, go black and identify the missing asset locally.

## Implementation and proof

Keep draft and program separate. Persist versioned banks and layouts per profile with atomic saves. Send committed scenes through the existing read-only Stage event stream with a revision, timing and full reconnect snapshot. Keep media decoding and OBS control off the audio thread. Restrict media access to validated local assets. The builder chooses internal types, UI components and caching limits.

Test preview isolation, failed loads, offline recovery, Auto timing and override, UV round trips, private titles, credential redaction and repeated OBS setup. Rehearse both layouts with a disposable OBS collection, a local recording and cue-only audio. Verify uninterrupted master audio across transitions and reconnects. Check orientation and seams separately in a private VRChat instance before claiming venue verification. No public stream, relay changes or native plugin in this work.
