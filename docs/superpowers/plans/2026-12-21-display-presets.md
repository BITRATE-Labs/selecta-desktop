# Display presets

Toolbar or View menu → preset → remembered Stacked, Split or Browse view → customize. Opening a take temporarily selects Review. Closing it restores the prior preset.

1. Test the layout hook in an isolated profile. In src/layout.tsx migrate the current book to Keyboard & Mouse, preserve each preset's view, and reset only that view. Verify persistence across reloads and temporary Review.
2. Connect the selector in src/main.tsx. Keep MIDI settings shared. Use preset defaults for divider resets in src/library-resize.tsx.
3. Add Max and Min to src/mixer.tsx and size them in src/equipment.css. Exercise channel isolation, disabled controls and compact layouts.
4. Run lint, build and isolated UI tests. Check audio state before and after switching.
