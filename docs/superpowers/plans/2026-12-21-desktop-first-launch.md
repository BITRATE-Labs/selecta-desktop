# Desktop first launch

New desktop profile → loading preferences and optional name → equipment and music → decks.
Either screen → Skip setup → decks. A setup tool → close → equipment and music.
Web, existing profiles and invitations → current destination. Help → First-time setup reopens both screens.

1. Test entry decisions in Tests/first-run.test.mjs. Read prior layout before React writes defaults. Exclude live and lab sessions.
2. Add the two screens in src/first-run.tsx. Use existing saved preferences and tools from src/main.tsx. No new sign-in service.
3. Verify navigation, persistence, keyboard dismissal and short-screen layout with browser fixtures. Run desktop and web checks.
