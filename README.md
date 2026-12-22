# MPC Grid

**[Open MPC Grid](https://pzuzarte.github.io/mpc-grid/)**

A step grid for the Akai MPC Sample that runs in your browser. Build patterns
across all 8 pad banks, keep them in 16 sequence slots, play them on the MPC live
over USB MIDI, and save them into a new copy of a project as MPC sequences.

It doesn't change the MPC's firmware or your original project files, and nothing
is uploaded: your projects stay on your computer and your card.

Visits to the page are counted anonymously with
[GoatCounter](https://www.goatcounter.com/help/privacy), which uses no cookies and
never receives your projects, samples or patterns.

Unofficial and not affiliated with or endorsed by Akai Professional or inMusic.
Back up projects you care about. It has been tested with MPC Sample firmware
1.3.0.12.

**Requires a current version of Google Chrome or Microsoft Edge.** Other browsers
don't offer the MIDI and folder access it needs.

The **Help** button in the page (or the ? key) explains setup, saving and every
control.

## MPC settings for live play

Connect the MPC by USB, press SHIFT + PAD 8 to open MIDI Configuration, then set:

- MIDI Port: USB
- MIDI In Channel: All
- Pad MIDI In: On

The MPC only makes sound if the loaded project has samples on the pads you use.

## Patterns and sequences

- Slots 1-16 are sequences. Click an empty slot to start a pattern there.
- During playback, clicking a slot queues it for the end of the loop.
- Duplicate copies the pattern to the next empty slot.
- Bars sets the length of the current pattern. Shortening it removes notes past
  the new end, and Undo brings them back.
- Banks A-H are along the top of the grid, or press keys 1-8. A dot means the
  bank has notes in this pattern. "In use" shows pads with samples or notes.
- Steps sets the grid to 1/8, 1/16 or 1/32. Triplets (or the T key) switches to
  three steps in the space of two.
- Note repeat makes each new step play 2-8 evenly spaced hits, drawn as bars in
  the step. Alt-click an existing step to apply the current setting to it. These
  are saved as ordinary notes, so the MPC plays and shows them as separate hits.
- Each note's length is drawn as a bar. Drag from an empty step to draw a note of
  any length, or drag a note to change it, while a click removes it. This is useful for cutting
  loops at an exact point when the pad is set to Note On. It snaps to the grid, or
  hold Alt for single ticks. Clicking adds a step at the New note length, and
  Cmd-drag fills separate steps.
- Right-click a step (or Control-click on a Mac) to edit its velocity (1-127),
  length and timing in ticks, and probability. A dashed outline marks a step with
  less than 100% probability. The grid honours probability during live playback;
  whether the MPC does after saving hasn't been confirmed.
- Live volume and Live pan move the whole track on the MPC right away, using MIDI
  controllers 7 and 10. They aren't saved to the project. In tests, the MPC didn't
  respond live to filter, resonance or tuning over MIDI.
- The grid resizes to fit the window. If steps would be too small to click, it
  shows fewer bars at a time with arrows to move between them, and follows the
  playhead during playback.

## Building drum kits

The **Kit** tab (or `#kit` at the end of the address) builds a kit for the MPC
Sample from samples on your computer:

- Choose your samples folder, then browse it, search it and hear samples with the
  arrow keys.
- The pads are laid out as on the MPC, in banks A-H. Press Enter or drag a sample
  onto a pad, or drop files from the Finder. Click a pad, or use the MPC
  software's keys (Z X C V, A S D F, Q W E R, 1 2 3 4), to hear it.
- Projects (.xpj) and MPC software drum programs (.xpm, as in Akai's expansions) in
  the samples folder show as kits. Double-click one, or press Enter, to load its
  samples onto the pads they're on in it: a project's from its `_[ProjectData]`
  folder, a program's from its own folder. Only each pad's first layer comes across.
  Expansions installed by the MPC software are in
  `/Library/Application Support/Akai/MPC/Content`. This is how to use the MPC Sample's factory kits: load a
  factory kit on the MPC (Project menu, Load Project, Internal, Kits), save it to the
  SD card, and copy it into your samples folder. Factory samples belong to Akai, so
  keep them out of this repository.
- Drag pads onto each other to swap them, or Alt-drag to copy. A swap moves the
  pads' notes and knob moves in every sequence too, so patterns keep their sounds.
- Each pad has a play mode, as on the MPC: One shot, Note on, Loop or Reverse. Set it
  with the 1/N/L/R button on its row or the Kit tab's Play menu; Save keeps it. To
  reverse a single hit, right-click it and press Reverse: it moves to a reversed copy of
  its pad on the first empty pad. Loop is not yet checked against an MPC-saved project.
- **Knob FX**, under the pads, is the MPC Sample's one insert effect. Press **Choose
  pads** and click the pads that play through it, or use **FX** for the selected pad.
  It can switch between LP Filter and Tape Delay, or edit the settings of whichever
  effect the project was saved with. This computer plays a stand-in for the effect, not
  the MPC's own sound. Edited projects are not yet checked on an MPC Sample.
- Choose **This computer (kit sounds)** in the Output menu to hear your patterns
  played through the kit from your computer, before saving it, even with no MPC
  connected. **MPC + this computer** plays both.
- **Save** (or Cmd+S, on any tab) saves the pads and your patterns into the open
  project, with the new samples added to its folder and the previous version kept
  as a backup. **Save as new** makes a new copy instead. Then use Copy to card.
  Pads changed and not saved yet are shown in the sequencer's grid in yellow.
- **New**, beside Save, starts again with blank pads and no patterns. If there
  are unsaved changes it asks first, with Save first, Don't save and Cancel.

WAVs at 44.1 kHz are copied as they are, and other audio is converted to 24-bit
44.1 kHz WAV. Kits saved this way haven't been tested on the hardware yet.

## Making sounds

The **Sounds** tab (or `#sounds`) makes drum hits (kick, snare, clap, hat, tom,
block, metal), deep basses (sub, 808, reese, acid, wobble, growl), stabs (house, organ, brass, dub, orch hit) and ambient sounds (pad,
drone, texture, shimmer, choir, swell, tape) from scratch in the browser. Each sound is a type, its slider settings and a seed, so the same three
always make the same sound.

- **Make variations** makes 8 sounds near the current one; **How different** sets
  how far they stray. Click one (or press 1-8) to carry on from it.
- **Keep** adds the sound to Kept sounds, with favourites, tags and search.
  They're remembered in this browser.
- **Put on pad** sends it to the Kit tab's selected pad as a 24-bit 44.1 kHz WAV;
  **Save WAV** saves it as a file.

## Playing with S-1 Grid

With [S-1 Grid](https://pzuzarte.github.io/s1-grid/) open in the same browser, Play,
Stop and tempo on either page control both. Untick Sync on either page to play them
separately.

## Working with projects

The MPC can't use MIDI and share its card at the same time:

1. Put the MPC in SD Card Access mode, click **Connect card**, and choose the
   card. Chrome may ask you to allow access again on later visits.
2. Pick a project under "On the card". It's copied into this browser's storage.
3. Exit SD Card Access mode to play and edit it live.
4. "Save to new project" writes a new project in this browser.
5. Back in SD Card Access mode, "Copy to card" adds it to the card without
   overwriting anything. Eject the card before leaving that mode.

Projects must be saved to the card on the MPC for the grid to see them.

**Sample names** come from the saved project, because MIDI doesn't carry them.
Load samples on the MPC, save the project to the card, and enter SD Card Access
mode. If that project is open, its pad names update within a few seconds and
unsaved patterns are kept.

**Keep your work on the card.** Unsaved patterns and projects in the grid live in
this browser's storage for the site. Clearing your browsing data for the site
erases them, and they won't appear in other browsers. Patterns made with "No
project" can't be saved into a project.

## Sending a pattern straight to the MPC (experimental)

"Send to MPC" plays the current pattern exactly once with MIDI start, clock and
stop, so the MPC can record it without SD mode or a new project file. Arm SEQ
RECORD on an empty sequence of the same length, with MIDI Sync In set to MIDI
Clock, then click the button. This hasn't been confirmed on the hardware.

## Known limits

- The BPM is the project's tempo. Typing a new one is saved with the project, as
  the master tempo and every sequence's tempo, so it opens at that tempo here and on the MPC.
- Sample assignment is edited on the MPC.
- Slots in use can be cleared but not removed from a project.
- A project whose format can't be reproduced exactly can be viewed but not saved,
  so nothing is ever silently altered.

## Development

The site is plain HTML, CSS and JavaScript with nothing to build. Serve the folder
from any local web server, because browsers only allow these features on secure
pages and localhost. Tests need Node.js 21 or later:

```bash
npm test
```
